<template>
	<section :aria-label="translate('Recurring commitments')">
		<h3>{{ translate("Recurring commitments") }}</h3>
		<v-alert v-if="message" :type="failed ? 'error' : 'success'" variant="tonal">{{ message }}</v-alert>
		<v-list density="compact" bg-color="transparent">
			<v-list-item v-for="row in schedules" :key="row.name" :title="row.purpose"
				:subtitle="[scheduleFrequency(row), row.amount + ' ' + row.currency, row.starts_on,
					row.stopped ? translate('Stopped') : row.ends_on].filter(Boolean).join(' · ')"
				:active="selected === row.name" :disabled="busy" @click="choose(row.name)" />
		</v-list>
		<v-btn v-if="more" :loading="loading" variant="text" @click="load(true)">{{ translate("More schedules") }}</v-btn>
		<form v-if="current && !current.stopped" @submit.prevent="generate">
			<v-text-field v-model="through" type="date" :label="translate('Generate through')" density="compact" />
			<v-btn type="submit" variant="tonal" :loading="busy" :disabled="!online">
				{{ translate("Generate commitments") }}
			</v-btn>
			<v-text-field v-model="stopReason" :label="translate('Reason to stop')" density="compact" />
			<v-btn variant="text" :disabled="!online || busy || !stopReason.trim()" @click="stop">
				{{ translate("Stop schedule") }}
			</v-btn>
		</form>
		<v-btn variant="text" :disabled="busy" @click="creating = !creating">{{ translate("New schedule") }}</v-btn>
		<form v-if="creating" @submit.prevent="create">
			<v-text-field v-model="purpose" :label="translate('Purpose')" density="compact" required />
			<v-text-field v-model="amount" :label="translate('Amount per occurrence')" inputmode="decimal" density="compact" required />
			<v-select v-model="frequency" :items="frequencies" :label="translate('Frequency')" density="compact" />
			<v-text-field v-if="frequency === 'Custom'" v-model="interval" type="number" min="1" max="366"
				:label="translate('Interval in days')" density="compact" required />
			<v-text-field v-model="startsOn" type="date" :label="translate('First due date')" density="compact" required />
			<v-text-field v-model="endsOn" type="date" :label="translate('End date')" density="compact" />
			<v-btn type="submit" color="primary" :loading="busy" :disabled="!online">{{ translate("Save schedule") }}</v-btn>
		</form>
	</section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Schedule {
	name: string;
	purpose: string;
	currency: string;
	amount: number;
	frequency: string;
	interval_months?: number | null;
	starts_on: string;
	ends_on: string | null;
	stopped: boolean | number;
}
const props = defineProps<{ account: string; online: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const schedules = ref<Schedule[]>([]);
const selected = ref<string | null>(null);
const current = computed(() => schedules.value.find((row) => row.name === selected.value));
const frequencies = ["Daily", "Weekly", "Monthly", "Custom"].map((value) => ({ value, title: translate(value) }));
const creating = ref(false);
const loading = ref(false);
const busy = ref(false);
const more = ref(false);
const message = ref("");
const failed = ref(false);
const purpose = ref("");
const amount = ref("");
const frequency = ref("Weekly");
const interval = ref("");
const startsOn = ref("");
const endsOn = ref("");
const through = ref("");
const stopReason = ref("");

function scheduleFrequency(row: Schedule) {
	const months = row.interval_months ?? 1;
	return row.frequency === "Monthly" && months > 1
		? translate("Every {0} months").replace("{0}", String(months))
		: translate(row.frequency);
}

function choose(name: string) {
	selected.value = name;
	through.value = stopReason.value = "";
}

async function load(append = false) {
	if (loading.value) return;
	loading.value = true;
	try {
		const rows = await api.call<Schedule[]>("posawesome.posawesome.api.recovery.list_schedules",
			{ account: props.account, start: append ? schedules.value.length : 0 }, { type: "GET", freeze: false });
		schedules.value = append ? [...schedules.value, ...rows] : rows;
		more.value = rows.length === 50;
	} catch {
		failed.value = true;
		message.value = translate("Recurring schedules could not be loaded.");
	} finally {
		loading.value = false;
	}
}

async function run<T>(method: string, args: Record<string, unknown>, onSuccess: (result: T) => Promise<void> | void) {
	if (!props.online || busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		const result = await api.call<T>(`posawesome.posawesome.api.recovery.${method}`,
			{ account: props.account, ...args }, { type: "POST", freeze: false });
		failed.value = false;
		await onSuccess(result);
	} catch {
		failed.value = true;
		message.value = translate("The schedule change could not be confirmed. Refresh the account before retrying.");
	} finally {
		busy.value = false;
	}
}

function create() {
	return run<{ schedule: string }>("create_schedule", {
		purpose: purpose.value, amount: amount.value, starts_on: startsOn.value,
		frequency: frequency.value, ends_on: endsOn.value || undefined,
		interval_days: frequency.value === "Custom" ? interval.value : undefined,
	}, async ({ schedule }) => {
		creating.value = false;
		purpose.value = amount.value = startsOn.value = endsOn.value = interval.value = "";
		message.value = translate("Schedule saved.");
		await load();
		choose(schedule);
	});
}
function generate() {
	if (!current.value || current.value.stopped) return;
	return run<{ commitments: string[]; has_more: boolean }>("generate_schedule_commitments",
		{ schedule: current.value.name, through_date: through.value || undefined },
		(result) => {
			message.value = result.has_more
				? translate("Commitments generated. Run again to continue through this date.")
				: translate(result.commitments.length ? "Commitments generated." : "No new commitments are due through this date.");
			emit("changed");
		});
}
function stop() {
	if (!current.value || current.value.stopped || !stopReason.value.trim()) return;
	return run("stop_schedule", { schedule: current.value.name, reason: stopReason.value }, async () => {
		stopReason.value = "";
		message.value = translate("Schedule stopped.");
		await load();
	});
}
onMounted(() => load());
</script>

<style scoped>
h3 { font-size: 1rem; margin-top: 12px; }
form { margin-block: 8px; }
</style>
