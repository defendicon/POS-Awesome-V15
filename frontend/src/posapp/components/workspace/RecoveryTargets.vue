<template>
	<section :aria-label="translate('Collection targets')">
		<v-btn variant="text" @click="toggle">{{ translate(open ? "Close targets" : "Collection targets") }}</v-btn>
		<template v-if="open">
			<v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
			<v-select v-model="selected" :items="choices" :label="translate('Collection target')" density="compact" :disabled="busy" />
			<v-btn v-if="nextStart !== null" variant="text" :loading="loading" @click="load(nextStart)">{{ translate("More targets") }}</v-btn>
			<template v-if="selected">
				<v-btn variant="tonal" :loading="measuring" @click="measure()">{{ translate("Measure achievement") }}</v-btn>
				<v-btn v-if="manager" variant="text" :disabled="busy" @click="archive">{{ translate("Archive target") }}</v-btn>
				<div v-if="performance">
					{{ translate(performance.next_after ? "Matched so far" : "Matched receipt achievement") }}:
					{{ money(performance.matched, performance.currency) }} / {{ money(performance.target_amount, performance.currency) }}
					<span v-if="!performance.next_after"> · {{ Math.round(100 * performance.matched / performance.target_amount) }}%</span>
					<v-btn v-if="performance.next_after" variant="text" :loading="measuring"
						@click="measure(performance.next_after)">{{ translate("Measure next batch") }}</v-btn>
				</div>
			</template>
			<v-btn v-if="manager" variant="text" :disabled="busy" @click="creating = !creating">{{ translate("New target") }}</v-btn>
			<form v-if="creating" @submit.prevent="create">
				<v-select v-model="scope" :items="scopes" :label="translate('Scope')" density="compact" />
				<v-text-field v-if="scope === 'Officer'" v-model="officer" :label="translate('Officer user ID')" density="compact" required />
				<v-text-field v-if="scope === 'Customer'" v-model="customer" :label="translate('Customer ID')" density="compact" required />
				<v-text-field v-model="from" type="date" :label="translate('From')" density="compact" required />
				<v-text-field v-model="through" type="date" :label="translate('Through')" density="compact" required />
				<v-text-field v-model="amount" :label="translate('Target amount')" inputmode="decimal" density="compact" required />
				<v-btn type="submit" :loading="busy" color="primary">{{ translate("Save target") }}</v-btn>
			</form>
		</template>
	</section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Target {
	name: string;
	scope: string;
	officer: string | null;
	customer: string | null;
	starts_on: string;
	ends_on: string;
}
interface Performance {
	matched: number;
	target_amount: number;
	currency: string;
	next_after: string | null;
}
const props = defineProps<{ company: string; manager: boolean; online: boolean }>();
const scopes = ["Company", "Officer", "Customer"].map((value) => ({ value, title: translate(value) }));
const open = ref(false);
const creating = ref(false);
const loading = ref(false);
const measuring = ref(false);
const busy = ref(false);
const error = ref("");
const selected = ref<string | null>(null);
const targets = ref<Target[]>([]);
const nextStart = ref<number | null>(null);
const performance = ref<Performance | null>(null);
const scope = ref("Company");
const officer = ref("");
const customer = ref("");
const from = ref("");
const through = ref("");
const amount = ref("");
const choices = computed(() => targets.value.map((row) => ({
	value: row.name, title: [translate(row.scope), row.officer || row.customer, row.starts_on, row.ends_on].filter(Boolean).join(" · "),
})));

function money(value: number, currency: string) {
	return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
}
function toggle() {
	open.value = !open.value;
	if (open.value) void load();
}
function call<T>(method: string, args: Record<string, unknown>, type: "GET" | "POST") {
	return api.call<T>(`posawesome.posawesome.api.recovery_targets.${method}`, { company: props.company, ...args },
		{ type, freeze: false });
}
async function load(start: number | null = 0) {
	if (loading.value || start === null || !props.online) return;
	loading.value = true;
	try {
		const result = await call<{ targets: Target[]; next_start: number | null }>("list_targets", { start }, "GET");
		targets.value = start ? [...targets.value, ...result.targets] : result.targets;
		nextStart.value = result.next_start;
	} catch {
		error.value = translate("Collection targets could not be loaded.");
	} finally {
		loading.value = false;
	}
}
async function measure(after?: string | null) {
	const target = selected.value;
	if (!target || measuring.value || !props.online) return;
	measuring.value = true;
	error.value = "";
	try {
		const result = await call<Performance>("get_target_performance", { target, after: after || undefined }, "GET");
		if (selected.value === target) {
			performance.value = { ...result, matched: Number(result.matched) + (after ? performance.value?.matched ?? 0 : 0) };
		}
	} catch {
		error.value = translate("Achievement could not be measured with the current receipt permissions.");
	} finally {
		measuring.value = false;
	}
}
async function save(method: string, args: Record<string, unknown>) {
	if (!props.online || !props.manager || busy.value) return false;
	busy.value = true;
	error.value = "";
	try {
		await call(method, args, "POST");
		await load();
		return true;
	} catch {
		error.value = translate("The target change could not be confirmed. Review the target list before retrying.");
		return false;
	} finally {
		busy.value = false;
	}
}
async function create() {
	if (await save("create_target", {
		scope: scope.value, starts_on: from.value, ends_on: through.value, amount: amount.value,
		officer: scope.value === "Officer" ? officer.value.trim() : undefined,
		customer: scope.value === "Customer" ? customer.value.trim() : undefined,
	})) {
		creating.value = false;
		officer.value = customer.value = from.value = through.value = amount.value = "";
	}
}
async function archive() {
	if (selected.value && await save("archive_target", { target: selected.value })) selected.value = null;
}
watch(selected, () => { performance.value = null; });
</script>
