<template>
	<section :aria-label="translate('Collection forecast')">
		<v-btn variant="text" @click="toggle">{{ translate(open ? "Close forecast" : "Collection forecast") }}</v-btn>
		<template v-if="open">
			<v-progress-linear v-if="loading" indeterminate />
			<v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
			<template v-if="enabled !== null">
				<v-btn v-if="manager" variant="text" :disabled="!online || loading" @click="setEnabled">
					{{ translate(enabled ? "Disable forecasting for this company" : "Enable forecasting for this company") }}
				</v-btn>
				<p v-if="!enabled">{{ translate("Forecasting is disabled for this company.") }}</p>
				<form v-else @submit.prevent="loadForecast">
					<v-text-field v-model="through" type="date" :label="translate('Forecast through')" density="compact" />
					<v-btn type="submit" variant="tonal" :disabled="!online" :loading="loading">{{ translate("Run forecast") }}</v-btn>
				</form>
				<template v-if="enabled">
					<v-btn v-if="manager" variant="text" :disabled="!online || loading" @click="toggleBehavioral">
						{{ translate(behavioral ? "Disable behavioral estimate" : "Enable behavioral estimate") }}
					</v-btn>
					<v-btn variant="text" :disabled="!online || loading" @click="saveSnapshot">{{ translate("Capture current forecast") }}</v-btn>
					<v-btn variant="text" :disabled="!online || loading" @click="loadSnapshots()">{{ translate("Snapshot history") }}</v-btn>
					<v-select v-if="snapshots.length" v-model="selectedSnapshot" :items="snapshotOptions"
						:label="translate('Saved snapshot')" density="compact" @update:model-value="openSnapshot" />
					<v-btn v-if="moreSnapshots" variant="text" :disabled="loading || !online" @click="loadSnapshots(true)">
						{{ translate("More snapshots") }}
					</v-btn>
					<p v-if="notice" role="status">{{ notice }}</p>
				</template>
			</template>
			<template v-if="forecast">
				<p>{{ translate(showingSnapshot ? "Saved snapshot" : "Live forecast") }} · {{ forecast.as_of }} – {{ forecast.through }}</p>
				<p v-for="balance in forecast.overdue" :key="balance.currency">
					{{ translate("Overdue outside forecast") }}: {{ money(balance.amount, balance.currency) }}
				</p>
				<p v-if="!forecast.rows.length">{{ translate("No expected collections in this period.") }}</p>
				<v-table v-else density="compact">
					<thead><tr>
						<th scope="col">{{ translate("Date") }}</th>
						<th scope="col">{{ translate("Open commitments") }}</th>
						<th scope="col">{{ translate("Projected installments") }}</th>
						<th scope="col">{{ translate("Expected cash in") }}</th>
						<th v-if="hasBehavioralEstimate" scope="col">{{ translate("Behavioral estimate") }}</th>
					</tr></thead>
					<tbody>
						<tr v-for="row in forecast.rows" :key="`${row.date}-${row.currency}`">
							<td>{{ row.date }}</td>
							<td>{{ money(row.committed, row.currency) }}</td>
							<td>{{ money(row.recurring, row.currency) }}</td>
							<td>{{ money(row.expected_cash_in, row.currency) }}</td>
							<td v-if="hasBehavioralEstimate">{{ row.behavioral_cash_in == null ? "—" : money(row.behavioral_cash_in, row.currency) }}</td>
						</tr>
					</tbody>
				</v-table>
			</template>
		</template>
	</section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Forecast {
	as_of: string;
	through: string;
	rows: { date: string; currency: string; committed: number; recurring: number; expected_cash_in: number; behavioral_cash_in?: number }[];
	overdue: { currency: string; amount: number }[];
}
const props = defineProps<{ company: string; account: string; manager: boolean; online: boolean }>();
const open = ref(false);
const loading = ref(false);
const enabled = ref<boolean | null>(null);
const forecast = ref<Forecast | null>(null);
const error = ref("");
const through = ref("");
const behavioral = ref(false);
const notice = ref("");
const snapshots = ref<{ name: string; as_of_date: string; through_date: string; creation: string }[]>([]);
const selectedSnapshot = ref<string | null>(null);
const showingSnapshot = ref(false);
const moreSnapshots = ref(false);
const snapshotOptions = computed(() => snapshots.value.map((row) => ({
	value: row.name, title: `${row.as_of_date} – ${row.through_date} · ${row.creation}`,
})));
const hasBehavioralEstimate = computed(() => forecast.value?.rows.some((row) => row.behavioral_cash_in != null));

function money(value: number, currency: string) {
	return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
}

async function call<T>(method: string, args: Record<string, unknown>, type: "GET" | "POST") {
	return api.call<T>(`posawesome.posawesome.api.recovery_forecast.${method}`, args, { type, freeze: false });
}

async function toggle() {
	open.value = !open.value;
	if (!open.value || loading.value || !props.online) return;
	loading.value = true;
	error.value = "";
	forecast.value = null;
	try {
		const result = await call<{ enabled: boolean; behavioral: boolean }>("get_forecast_settings", { company: props.company }, "GET");
		enabled.value = result.enabled;
		behavioral.value = result.behavioral;
	} catch {
		enabled.value = null;
		error.value = translate("Forecasting settings could not be loaded.");
	} finally {
		loading.value = false;
	}
}

async function setEnabled() {
	if (!props.manager || !props.online || loading.value || enabled.value === null) return;
	loading.value = true;
	error.value = "";
	try {
		const result = await call<{ enabled: boolean }>("set_forecasting_enabled",
			{ company: props.company, enabled: enabled.value ? 0 : 1 }, "POST");
		enabled.value = result.enabled;
		forecast.value = null;
	} catch {
		error.value = translate("The forecasting setting change could not be confirmed.");
	} finally {
		loading.value = false;
	}
}

async function loadForecast() {
	if (!enabled.value || !props.online || loading.value) return;
	loading.value = true;
	forecast.value = null;
	error.value = "";
	try {
		showingSnapshot.value = false;
		selectedSnapshot.value = null;
		forecast.value = await call<Forecast>("get_account_forecast",
			{ account: props.account, through_date: through.value || undefined }, "GET");
	} catch {
		error.value = translate("The forecast could not be loaded. Check the date and account access.");
	} finally {
		loading.value = false;
	}
}
async function toggleBehavioral() {
	if (!props.manager || !props.online || loading.value) return;
	loading.value = true;
	error.value = "";
	try {
		const result = await call<{ behavioral: boolean }>("set_behavioral_enabled",
			{ company: props.company, enabled: behavioral.value ? 0 : 1 }, "POST");
		behavioral.value = result.behavioral;
		forecast.value = null;
	} catch {
		error.value = translate("The behavioral setting change could not be confirmed.");
	} finally {
		loading.value = false;
	}
}
async function snapshotPage(append = false) {
	const rows = await call<typeof snapshots.value>("list_snapshots",
		{ account: props.account, start: append ? snapshots.value.length : 0 }, "GET");
	moreSnapshots.value = rows.length === 25;
	snapshots.value = append ? [...snapshots.value, ...rows] : rows;
}
async function loadSnapshots(append = false) {
	if (!props.online || loading.value) return;
	loading.value = true;
	error.value = "";
	try {
		await snapshotPage(append);
		notice.value = snapshots.value.length ? "" : translate("No saved forecasts.");
	} catch {
		error.value = translate("Snapshot history could not be loaded.");
	} finally {
		loading.value = false;
	}
}
async function saveSnapshot() {
	if (!props.online || loading.value) return;
	loading.value = true;
	error.value = "";
	try {
		const result = await call<{ created: boolean }>("save_snapshot",
			{ account: props.account, through_date: through.value || undefined }, "POST");
		notice.value = translate(result.created ? "Forecast snapshot saved." : "This forecast is already saved.");
	} catch {
		error.value = translate("The snapshot could not be confirmed. Check snapshot history before retrying.");
	} finally {
		loading.value = false;
	}
}
async function openSnapshot(snapshot: string | null) {
	if (!snapshot || !props.online || loading.value) return;
	loading.value = true;
	error.value = "";
	try {
		forecast.value = await call<Forecast>("get_snapshot", { account: props.account, snapshot }, "GET");
		showingSnapshot.value = true;
	} catch {
		error.value = translate("The selected snapshot could not be loaded.");
	} finally {
		loading.value = false;
	}
}
</script>
