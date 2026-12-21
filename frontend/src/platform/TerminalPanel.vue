<script setup lang="ts">
import CashSale from "./CashSale.vue";
import { ref, onMounted, onUnmounted, computed } from "vue";
import type { TerminalHost, TerminalSummary, Prepared, Locked, TerminalAction } from "./terminalHost";

const props = defineProps<{ host: TerminalHost }>();
const activate = ref(false),
	releaseConfirmed = ref(false);
const site = ref(""),
	pin = ref(""),
	cashier = ref("");
const locked = ref<Locked>({ prepared: false, cashiers: [] });
const profile = ref<TerminalSummary>();
const info = ref<Prepared>();
const running = ref(""),
	progress = ref(""),
	error = ref("");
const sections = { items: "Items", customers: "Customers", prices: "Prices", stock: "Stock" };
type Resource = keyof typeof sections;
const fields: Record<Resource, [string, string][]> = {
	items: [
		["item_code", "Code"],
		["item_name", "Item"],
		["stock_uom", "UOM"],
	],
	customers: [
		["name", "ID"],
		["customer_name", "Customer"],
		["default_price_list", "Price list"],
	],
	prices: [
		["item_code", "Item"],
		["price_list", "Price list"],
		["price_list_rate", "Rate"],
		["currency", "Currency"],
		["uom", "UOM"],
		["customer", "Customer"],
		["valid_from", "From"],
		["valid_upto", "To"],
	],
	stock: [
		["item_code", "Item"],
		["warehouse", "Warehouse"],
		["actual_qty", "Quantity"],
	],
};
const sale = ref<InstanceType<typeof CashSale>>();
const active = ref<Resource>("items");
const records = ref<Record<string, string>[]>([]),
	query = ref("");
const notice = ref("");
const summary = computed(() => info.value || profile.value);
let timer: ReturnType<typeof setTimeout>;
let unsubscribe: () => void;
let epoch = 0;
function clearView() {
	epoch++;
	clearTimeout(timer);
	profile.value = info.value = undefined;
	records.value = [];
	query.value = pin.value = "";
	active.value = "items";
}
async function request<T>(action: TerminalAction, data?: unknown) {
	const { error: failure, value } = await props.host.request(action, data);
	if (failure || !value) throw Error(failure || "No terminal response.");
	return value as T;
}
async function loadRows() {
	const result = await request<{ info: Prepared; results: Record<string, string>[] }>("search", {
		resource: active.value,
		query: query.value,
	});
	return result;
}
async function run(action: TerminalAction) {
	if (running.value && action !== "lock") return;
	if (action === "lock" || action === "login") clearView();
	const ticket = epoch;
	running.value = action;
	error.value = progress.value = notice.value = "";
	try {
		if (action === "release") {
			const response = await request<{ backup: { bytes: number } }>("release");
			clearView();
			activate.value = releaseConfirmed.value = false;
			notice.value =
				"Windows billing disabled. Backup verified (" +
				response.backup.bytes +
				" bytes). Resume the web till in Safe Refresh.";
		} else if (action === "status" || action === "lock") {
			const result = await request<Locked>(action);
			if (ticket !== epoch) return;
			locked.value = result;
			cashier.value = result.cashiers[0]?.user || "";
		} else if (action === "login") {
			activate.value = releaseConfirmed.value = false;
			const result = await request<TerminalSummary>(action, site.value.trim());
			if (ticket === epoch) profile.value = result;
		} else {
			records.value = [];
			if (action !== "search") {
				const credentials =
					action === "unlock"
						? { user: cashier.value, pin: pin.value }
						: { activate: activate.value && !info.value };
				pin.value = "";
				const result = await request<
					Prepared | (Locked & { locked: true; counts: Record<string, number> })
				>(action, credentials);
				if (ticket !== epoch) return;
				if ("locked" in result) {
					clearView();
					locked.value = result;
					cashier.value = result.cashiers[0]?.user || "";
					const totals = Object.entries(sections)
						.map(([id, title]) => title + " " + result.counts[id])
						.join(" · ");
					notice.value =
						"Profile saved. " +
						totals +
						". ERPNext terminal is locked. " +
						(cashier.value
							? "Use a prepared cashier PIN to view the catalog."
							: "Unlock the cashier in ERPNext and prepare again.");
					return;
				}
				info.value = result;
				clearTimeout(timer);
				timer = setTimeout(() => void run("lock"), Math.max(0, result.expires - Date.now()));
			}
			const result = await loadRows();
			if (ticket === epoch) {
				info.value = result.info;
				records.value = result.results;
			}
		}
	} catch (err) {
		if (ticket !== epoch) return;
		error.value = err instanceof Error ? err.message : "Terminal unavailable.";
		if (action === "search" || action === "prepare") {
			clearView();
			try {
				locked.value = await request<Locked>("lock");
				cashier.value = locked.value.cashiers[0]?.user || "";
			} catch {
				error.value += " Restart the app before retrying.";
			}
		}
	} finally {
		if (ticket === epoch || (!profile.value && !info.value)) running.value = "";
	}
}
function show(resource: Resource) {
	active.value = resource;
	query.value = "";
	void run("search");
}
onMounted(() => {
	unsubscribe = props.host.onProgress((event) => {
		progress.value = event.resource + " · " + event.count.toLocaleString() + " records";
	});
	void run("status");
});
onUnmounted(() => {
	clearTimeout(timer);
	unsubscribe?.();
});
</script>

<template>
	<div class="terminal">
		<p>Cash sales are saved locally. Enable automatic sync to post them to ERPNext.</p>
		<p v-if="error" role="alert">{{ error }}</p>
		<p v-if="notice" role="status">{{ notice }}</p>
		<template v-if="!summary">
			<form @submit.prevent="run('login')">
				<label
					>ERPNext site<input
						v-model="site"
						type="url"
						placeholder="https://your-site.example"
						required
						:disabled="!!running"
				/></label>
				<button :disabled="!!running">
					{{ running === "login" ? "Signing in…" : "Sign in to ERPNext" }}
				</button>
			</form>
			<p>Use the account with an open POS shift. Your site handles login and verification.</p>
			<form v-if="locked.cashiers.length" @submit.prevent="run('unlock')">
				<label
					>Offline cashier<select v-model="cashier" :disabled="!!running">
						<option v-for="entry in locked.cashiers" :key="entry.user" :value="entry.user">
							{{ entry.name }}
						</option>
					</select></label
				>
				<label
					>Cashier PIN<input
						v-model="pin"
						type="password"
						inputmode="numeric"
						autocomplete="off"
						maxlength="8"
						required
						:disabled="!!running"
				/></label>
				<button :disabled="!!running">Unlock offline</button>
			</form>
			<p v-else-if="locked.prepared">No valid offline cashier access. Sign in and prepare again.</p>
		</template>
		<template v-else>
			<h2>{{ summary.name }} · {{ summary.company }}</h2>
			<p>{{ summary.site }} · {{ summary.user }}</p>
			<p>
				{{ summary.opening }} · {{ summary.warehouse }} · {{ summary.priceList }} ·
				{{ summary.currency }}
			</p>
			<section v-if="profile && !info">
				<p>
					Device-wide pending invoices {{ profile.pending }} · Saved carts {{ profile.drafts }} ·
					Mode {{ profile.mode }}
				</p>
				<label
					v-if="
						['web', 'arming'].includes(profile.mode || '') && !profile.pending && !profile.drafts
					"
				>
					<input type="checkbox" v-model="activate" :disabled="!!running" /> Activate Windows
					billing after preparation. I paused the original till in Safe Refresh and checked the
					profile, totals, printers and hardware.
				</label>
				<template v-if="profile.mode !== 'web'">
					<label
						><input type="checkbox" v-model="releaseConfirmed" :disabled="!!running" /> Stop
						Windows billing and return this opening to the web till</label
					>
					<button
						:disabled="!!running || !releaseConfirmed || !!profile.pending || !!profile.drafts"
						@click="run('release')"
					>
						Release opening
					</button>
				</template>
			</section>
			<div class="actions">
				<button v-if="profile" :disabled="!!running" @click="run('prepare')">
					{{ info ? "Refresh data" : "Prepare this profile" }}
				</button>
				<button class="outline" :disabled="!!running" @click="run('lock')">Lock terminal</button>
			</div>
			<p v-if="running === 'prepare'" role="status">
				Syncing {{ progress || "profile…" }} Keep the app open.
			</p>
			<template v-if="info">
				<CashSale
					v-if="info.billing"
					ref="sale"
					:host="host"
					:currency="info.currency"
					@lock="run('lock')"
				/>
				<p v-else>Lock and unlock with your offline cashier PIN to start billing.</p>
				<p>Saved {{ new Date(info.prepared).toLocaleString() }} · {{ info.cashier }}</p>
				<p v-if="!info.offlineUsers">
					No offline PIN access issued. Set up a cashier PIN in ERPNext before preparing again.
				</p>
				<p v-if="info.stale" role="alert">
					Cached data is stale. Refresh online before relying on these values.
				</p>
				<div class="actions">
					<button
						v-for="(title, id) in sections"
						:key="id"
						:disabled="!!running"
						:aria-pressed="id === active"
						:class="{ outline: id !== active }"
						@click="show(id)"
					>
						{{ title }} {{ info.counts[id]?.toLocaleString() }}
					</button>
				</div>
				<form @submit.prevent="run('search')">
					<label
						>Search {{ sections[active].toLowerCase()
						}}<input v-model="query" maxlength="140" type="search" :disabled="!!running"
					/></label>
					<button :disabled="!!running">Search</button>
				</form>
				<p v-if="running === 'search'">Searching…</p>
				<div v-else-if="records.length" class="grid">
					<table>
						<thead>
							<tr>
								<th v-if="info.billing && ['items', 'customers'].includes(active)">Cart</th>
								<th v-for="[key, title] in fields[active]" :key="key">{{ title }}</th>
							</tr>
						</thead>
						<tbody>
							<tr v-for="(row, i) in records" :key="i">
								<td v-if="info.billing && active === 'items'">
									<button @click="sale?.send({ op: 'add', code: row.item_code })">
										Add
									</button>
								</td>
								<td v-if="info.billing && active === 'customers'">
									<button @click="sale?.send({ op: 'customer', customer: row.name })">
										Select
									</button>
								</td>
								<td v-for="[key] in fields[active]" :key="key">{{ row[key] ?? "—" }}</td>
							</tr>
						</tbody>
					</table>
				</div>
				<p v-else-if="!running">No records found.</p>
				<p v-if="records.length === 30">First 30 matches. Narrow your search to see more.</p>
			</template>
		</template>
	</div>
</template>

<style scoped>
.terminal {
	margin: 12px 0 20px;
	overflow-wrap: anywhere;
}
h2 {
	margin-top: 18px;
	font-size: 21px;
}
p {
	font-size: 14px;
	line-height: 1.6;
	opacity: 0.85;
}
form,
.actions {
	margin: 18px 0 12px;
	display: flex;
	gap: 10px;
	align-items: end;
	flex-wrap: wrap;
}
label {
	flex: 1 1 155px;
	font-size: 14px;
	font-weight: 700;
}
input,
select {
	display: block;
	width: 100%;
	font-weight: 400;
	border: 1px solid #829595;
	padding: 10px;
	border-radius: 7px;
	margin-top: 5px;
	color: inherit;
}
select {
	appearance: auto;
}
button {
	border-radius: 7px;
	font-weight: 700;
	padding: 11px 16px;
	background: #10624f;
	color: white;
	font-size: 14px;
}
button.outline {
	color: inherit;
	background: transparent;
	border: 1px solid #829595;
}
button:disabled {
	opacity: 0.6;
	cursor: wait;
}
[role="alert"] {
	padding: 12px;
	background: #ffe9d9;
	color: #692d13;
	margin-top: 12px;
	border-radius: 8px;
}
.grid {
	overflow: auto;
	max-height: 340px;
	border: 1px solid #82959566;
	border-radius: 8px;
}
table {
	border-collapse: collapse;
	width: 100%;
	font-size: 14px;
	white-space: nowrap;
}
td,
th {
	text-align: left;
	border-bottom: 1px solid #82959544;
	padding: 9px 12px;
}
th {
	background: #e2f1ed;
	color: #163c32;
	position: sticky;
	top: 0;
}
</style>
