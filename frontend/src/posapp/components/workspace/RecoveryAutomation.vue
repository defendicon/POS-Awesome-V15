<template>
	<section :aria-label="translate('Recovery automation')">
		<v-btn variant="text" @click="toggle">{{ translate(open ? "Close automation" : "Recovery automation") }}</v-btn>
		<template v-if="open">
			<v-progress-linear v-if="loading" indeterminate />
			<v-alert v-if="message" :type="failed ? 'error' : 'success'" variant="tonal">{{ message }}</v-alert>
			<form v-if="ready" @submit.prevent="save">
				<v-switch v-model="enabled" :label="translate('Generate recurring commitments hourly')" density="compact" />
				<v-text-field v-model="leadDays" type="number" min="0" max="30" step="1"
					:label="translate('Generate up to this many days in advance')" density="compact" required />
				<v-switch v-model="remindersEnabled" :label="translate('Show scheduled follow-up reminders in Recovery Center')" density="compact" />
				<v-text-field v-if="remindersEnabled" v-model="reminderLeadDays" type="number" min="0" max="30" step="1"
					:label="translate('Remind this many days in advance')" density="compact" required />
				<v-btn type="submit" color="primary" :disabled="!online" :loading="loading">{{ translate("Save automation settings") }}</v-btn>
			</form>
		</template>
	</section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Settings { enabled: boolean; lead_days: number; reminders_enabled: boolean; reminder_lead_days: number }
const props = defineProps<{ company: string; online: boolean }>();
const open = ref(false);
const ready = ref(false);
const loading = ref(false);
const enabled = ref(false);
const leadDays = ref("0");
const remindersEnabled = ref(false);
const reminderLeadDays = ref("0");
const failed = ref(false);
const message = ref("");

function useSettings(settings: Settings) {
	enabled.value = settings.enabled;
	leadDays.value = String(settings.lead_days);
	remindersEnabled.value = settings.reminders_enabled;
	reminderLeadDays.value = String(settings.reminder_lead_days);
	ready.value = true;
}

async function toggle() {
	open.value = !open.value;
	if (!open.value || loading.value || !props.online) return;
	loading.value = true;
	ready.value = false;
	message.value = "";
	try {
		useSettings(await api.call<Settings>(
			"posawesome.posawesome.api.recovery_automation.get_automation_settings", { company: props.company },
			{ type: "GET", freeze: false },
		));
	} catch {
		failed.value = true;
		message.value = translate("Automation settings could not be loaded.");
	} finally {
		loading.value = false;
	}
}
async function save() {
	if (!props.online || loading.value) return;
	loading.value = true;
	message.value = "";
	try {
		useSettings(await api.call<Settings>(
			"posawesome.posawesome.api.recovery_automation.configure_automation",
			{ company: props.company, enabled: enabled.value ? 1 : 0, lead_days: leadDays.value,
				reminders_enabled: remindersEnabled.value ? 1 : 0, reminder_lead_days: reminderLeadDays.value },
			{ type: "POST", freeze: false },
		));
		failed.value = false;
		message.value = translate("Automation settings saved.");
	} catch {
		failed.value = true;
		message.value = translate("The automation settings could not be confirmed.");
	} finally {
		loading.value = false;
	}
}
</script>
