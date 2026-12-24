<script setup lang="ts">
import { reactive, ref, watch, onMounted, onUnmounted } from "vue";
import type { TerminalHost } from "./terminalHost";
const props = defineProps<{ host: TerminalHost; online: boolean; customer?: string; empty: boolean }>();
const emit = defineEmits<{ created: []; choose: [id: string] }>();
const groups = ref<string[]>([]),
	territories = ref<string[]>([]),
	busy = ref(false),
	message = ref(""),
	editing = ref(false);
type Credit = {
	customer: string;
	summary: {
		company: string;
		as_of: string;
		currency: string;
		outstanding: Record<string, number> | null;
		overdue: Record<string, number> | null;
		available_credit: number | null;
		last_payment: { date: string; amount: number; currency: string } | null;
	};
	invoices: {
		name: string;
		due_date: string;
		party_account_currency: string;
		outstanding_amount: number;
	}[];
};
const credit = ref<Credit>();
let generation = 0;
watch(
	() => [props.customer, props.online] as const,
	() => {
		generation++;
		credit.value = undefined;
		message.value = "";
	},
	{ flush: "sync" },
);
function balances(rows: Record<string, number> | null) {
	return rows
		? Object.entries(rows)
				.map(([currency, amount]) => currency + " " + amount)
				.join(" · ") || "0"
		: "Unavailable";
}
async function checkCredit() {
	const customer = props.customer;
	if (!customer || !props.online || busy.value) return;
	const ticket = ++generation;
	busy.value = true;
	message.value = "";
	credit.value = undefined;
	try {
		const { value, error } = await props.host.request("customerDesk", {
			operation: "credit",
			fields: { customer },
		});
		const result = value as Credit;
		if (
			error ||
			result?.customer !== customer ||
			!result.summary ||
			!Array.isArray(result.invoices)
		)
			throw Error();
		if (ticket === generation) credit.value = result;
	} catch {
		if (ticket === generation)
			message.value = "Credit unavailable. Check your connection and profile permissions.";
	} finally {
		busy.value = false;
	}
}
const blank = () => ({
	customer_name: "",
	mobile_no: "",
	customer_group: "",
	territory: "",
	customer_type: "Individual",
});
const fields = reactive(blank());
const choices = ref<{ id: string; name: string }[]>([]);
const pending = ref(0);
let interval: ReturnType<typeof setInterval>;
let syncing = false;
async function syncCustomers() {
	if (syncing || busy.value) return;
	syncing = true;
	try {
		const { value, error } = await props.host.request("customerDesk", {
			operation: props.online && pending.value ? "flush" : "list",
		});
		if (error || !value) {
			if (pending.value)
				message.value =
					"Customer pending. Check ERPNext permissions, group, territory and duplicates.";
			return;
		}
		const result = value as { count: number; sent?: number };
		pending.value = result.count;
		choices.value = (value as any).customers || [];
		if (result.sent) {
			message.value = "Customer synced. Search after catalog refresh.";
			emit("created");
		}
	} catch {
		message.value = "Customer sync unavailable. Check connection.";
	} finally {
		syncing = false;
	}
}
onMounted(() => {
	void syncCustomers();
	interval = setInterval(syncCustomers, 30000);
});
onUnmounted(() => clearInterval(interval));
watch(
	() => props.online,
	(online) => {
		if (online) {
			if (editing.value && !groups.value.length) void run("options");
			void syncCustomers();
		}
	},
);
async function run(operation: "options" | "create") {
	if (busy.value || !props.empty) return;
	if (!props.online && operation === "options") {
		editing.value = true;
		return;
	}
	busy.value = true;
	message.value = "";
	try {
		const { value, error } = await props.host.request("customerDesk", {
			operation: props.online ? operation : "queue",
			fields: { ...fields },
		});
		if (error || !value) throw Error();
		if ("count" in (value as object)) {
			pending.value = (value as { count: number }).count;
			editing.value = false;
			Object.assign(fields, blank());
			choices.value = (value as any).customers || [];
			emit("choose", (value as any).selected);
			message.value = "Saved offline. Select a pending customer to bill.";
			return;
		}
		const result = value as { name?: string; groups?: string[]; territories?: string[] };
		if (operation === "options") {
			groups.value = result.groups ?? [];
			territories.value = result.territories ?? [];
			if (!groups.value.length || !territories.value.length) throw Error();
			editing.value = true;
		} else {
			if (!result.name) throw Error();
			editing.value = false;
			Object.assign(fields, blank());
			message.value = "Created " + result.name + ". Search after catalog sync.";
			emit("created");
		}
	} catch {
		message.value =
			operation === "create"
				? "Creation unconfirmed. Check ERPNext for an existing customer before retrying."
				: "Check ERPNext permissions, customer groups and territories.";
	} finally {
		busy.value = false;
	}
}
</script>
<template>
	<section class="customer-tools">
		<select
			v-if="choices.length"
			aria-label="Pending customers"
			:value="customer || ''"
			@change="emit('choose', ($event.target as HTMLSelectElement).value)"
		>
			<option value="" disabled>Pending customers</option>
			<option v-for="r in choices" :key="r.id" :value="r.id">
				{{ r.name }} · {{ r.id.slice(-6) }}
			</option>
		</select>
		<button v-if="pending" type="button" :disabled="!online || busy" @click="syncCustomers">
			Customers pending · {{ pending }} · Retry
		</button>
		<button
			type="button"
			:disabled="busy || !empty"
			title="Requires an empty register cart"
			@click="editing ? (editing = false) : run('options')"
		>
			{{ editing ? "Cancel" : "New customer" }}
		</button>
		<form v-if="editing" @submit.prevent="run('create')">
			<input
				v-model.trim="fields.customer_name"
				placeholder="Customer name"
				aria-label="Customer name"
				maxlength="140"
				required
			/>
			<input
				v-model.trim="fields.mobile_no"
				type="tel"
				aria-label="Mobile number"
				placeholder="Mobile number"
				maxlength="40"
				required
			/>
			<select v-model="fields.customer_type" aria-label="Customer type">
				<option>Individual</option>
				<option>Company</option>
			</select>
			<input
				v-if="!online"
				v-model.trim="fields.customer_group"
				placeholder="ERPNext customer group"
				required
			/><select v-else v-model="fields.customer_group" aria-label="Customer group" required>
				<option value="" disabled>Customer group</option>
				<option v-for="g in groups" :key="g">{{ g }}</option>
			</select>
			<input
				v-if="!online"
				v-model.trim="fields.territory"
				placeholder="ERPNext territory"
				required
			/><select v-else v-model="fields.territory" aria-label="Territory" required>
				<option value="" disabled>Territory</option>
				<option v-for="g in territories" :key="g">{{ g }}</option>
			</select>
			<button :disabled="busy || !empty">
				{{ online ? "Create in ERPNext" : "Save offline" }}
			</button>
		</form>
		<button
			type="button"
			v-if="customer && !editing"
			:disabled="busy || !online"
			@click="credit ? (credit = undefined) : checkCredit()"
		>
			{{ credit ? "Hide credit" : "Credit summary" }}
		</button>
		<div class="credit" v-if="credit && online && credit.customer === customer && !editing">
			<strong>{{ customer }} · {{ credit.summary.company }} · {{ credit.summary.as_of }}</strong>
			<small>ERPNext only · excludes unsynced sales</small>
			<div>Outstanding {{ balances(credit.summary.outstanding) }}</div>
			<div>Overdue {{ balances(credit.summary.overdue) }}</div>
			<div v-if="credit.summary.available_credit != null">
				Available credit {{ credit.summary.currency }} {{ credit.summary.available_credit }}
			</div>
			<div v-if="credit.summary.last_payment">
				Last payment {{ credit.summary.last_payment.date }} ·
				{{ credit.summary.last_payment.currency }} {{ credit.summary.last_payment.amount }}
			</div>
			<details v-if="credit.invoices.length">
				<summary>Open invoices (first 10 by due date)</summary>
				<div v-for="row in credit.invoices" :key="row.name">
					{{ row.name }} · {{ row.due_date }} · {{ row.party_account_currency }}
					{{ row.outstanding_amount }}
				</div>
			</details>
		</div>
		<small role="status">{{ message }}</small>
	</section>
</template>
<style scoped>
.customer-tools {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 6px;
}
.credit {
	width: 100%;
	overflow-wrap: anywhere;
	display: grid;
	gap: 4px;
	max-height: 190px;
	overflow: auto;
}
form {
	width: 100%;
	display: grid;
	gap: 6px;
	grid-template-columns: repeat(auto-fit, minmax(min(145px, 100%), 1fr));
}
input,
select {
	min-width: 0;
	width: 100%;
}
</style>
