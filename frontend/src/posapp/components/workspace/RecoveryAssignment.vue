<template>
	<section :aria-label="translate('Recovery assignment')">
		<v-btn variant="text" @click="toggle">{{ translate(open ? "Close assignment" : "Assignment history") }}</v-btn>
		<template v-if="open">
			<v-progress-linear v-if="loading" indeterminate />
			<v-alert v-if="message" :type="failed ? 'error' : 'success'" variant="tonal">{{ message }}</v-alert>
			<template v-if="state">
				<p>{{ translate("Assigned officer") }}: {{ state.officer }}</p>
				<v-btn v-if="manager" variant="text" :disabled="!online || busy" @click="setEnabled">
					{{ translate(state.enabled ? "Disable reassignment for this company" : "Enable reassignment for this company") }}
				</v-btn>
				<form v-if="manager && state.enabled" @submit.prevent="reassign">
					<v-text-field v-model="officer" :label="translate('New officer user ID')" density="compact" required />
					<v-text-field v-model="reason" :label="translate('Assignment reason')" density="compact" required />
					<v-btn type="submit" color="primary" :loading="busy" :disabled="!online">{{ translate("Reassign") }}</v-btn>
				</form>
				<v-list density="compact">
					<v-list-item v-for="event in state.events" :key="event.name"
						:title="`${event.previous_officer || translate('Unassigned')} → ${event.officer}`"
						:subtitle="[event.creation, event.owner, event.reason].join(' · ')" />
				</v-list>
				<v-btn v-if="more" :loading="loading" variant="text" @click="load(true)">{{ translate("More history") }}</v-btn>
			</template>
		</template>
	</section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface AssignmentHistory {
	officer: string;
	enabled: boolean;
	events: { name: string; previous_officer: string | null; officer: string; creation: string; owner: string; reason: string }[];
}
const props = defineProps<{ account: string; company: string; manager: boolean; online: boolean }>();
const emit = defineEmits<{ assigned: [officer: string] }>();
const open = ref(false);
const busy = ref(false);
const loading = ref(false);
const more = ref(false);
const state = ref<AssignmentHistory | null>(null);
const officer = ref("");
const reason = ref("");
const failed = ref(false);
const message = ref("");

function toggle() {
	open.value = !open.value;
	if (open.value) void load();
}
async function load(append = false) {
	if (loading.value) return;
	loading.value = true;
	try {
		const result = await api.call<AssignmentHistory>(
			"posawesome.posawesome.api.recovery_assignment.get_assignment_history",
			{ account: props.account, start: append ? state.value?.events.length ?? 0 : 0 },
			{ type: "GET", freeze: false },
		);
		more.value = result.events.length === 50;
		state.value = { ...result, events: append ? [...(state.value?.events ?? []), ...result.events] : result.events };
	} catch {
		failed.value = true;
		message.value = translate("Assignment history could not be loaded.");
	} finally {
		loading.value = false;
	}
}
async function save<T>(method: string, args: Record<string, unknown>, success: (result: T) => void) {
	if (!props.manager || !props.online || busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		const result = await api.call<T>(`posawesome.posawesome.api.recovery_assignment.${method}`,
			args, { type: "POST", freeze: false });
		failed.value = false;
		success(result);
	} catch {
		failed.value = true;
		message.value = translate("The assignment change could not be confirmed. Review the current assignment.");
		await load();
	} finally {
		busy.value = false;
	}
}
function setEnabled() {
	if (!state.value) return;
	return save<{ enabled: boolean }>("set_reassignment_enabled",
		{ company: props.company, enabled: state.value.enabled ? 0 : 1 },
		({ enabled }) => { if (state.value) state.value.enabled = enabled; });
}
async function reassign() {
	if (!state.value?.enabled || !officer.value.trim() || !reason.value.trim()) return;
	await save<{ officer: string; changed: boolean }>("reassign_account", {
		account: props.account, officer: officer.value.trim(), reason: reason.value.trim(),
		expected_officer: state.value.officer,
	}, (result) => {
		officer.value = reason.value = "";
		message.value = translate(result.changed ? "Account reassigned." : "The account already has this officer.");
		emit("assigned", result.officer);
		void load();
	});
}
</script>
