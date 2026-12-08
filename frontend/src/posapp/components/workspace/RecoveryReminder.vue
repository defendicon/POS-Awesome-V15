<template>
	<section :aria-label="translate('Reminder')">
		<v-btn variant="text" @click="open = !open">{{ translate("Reminder") }}</v-btn>
		<form v-if="open" @submit.prevent="loadPreview">
			<v-select v-model="language" :items="languages" :label="translate('Language')" density="compact" />
			<v-select v-model="template" :items="templates" :label="translate('Template')" density="compact" />
			<v-select v-if="needsCommitment" v-model="commitment" :items="commitmentOptions"
				:label="translate('Commitment')" density="compact" required />
			<v-select v-if="template === 'acknowledgment'" v-model="paymentEntry" :items="receiptOptions"
				:label="translate('Submitted receipt')" density="compact" required />
			<v-btn type="submit" variant="tonal" :loading="loading" :disabled="!online">{{ translate("Preview") }}</v-btn>
			<v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
			<template v-if="preview">
				<v-textarea :model-value="preview.text" :dir="language === 'ur' ? 'rtl' : 'ltr'" readonly
					:label="translate('Message preview')" auto-grow density="compact" />
				<v-btn variant="text" @click="copy">{{ translate("Copy message") }}</v-btn>
				<v-btn v-if="whatsappUrl && online" :href="whatsappUrl" target="_blank" rel="noopener noreferrer"
					variant="text">{{ translate("Open WhatsApp") }}</v-btn>
				<span v-if="copied" role="status">{{ translate("Copied") }}</span>
			</template>
		</form>
	</section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Preview { text: string; whatsapp_number: string | null }
const props = defineProps<{
	account: string;
	online: boolean;
	commitments: { name: string; purpose: string; status: string }[];
}>();
const open = ref(false);
const languages = [{ value: "en", title: translate("English") }, { value: "ur", title: "اردو" }];
const templates = [
	{ value: "normal", title: translate("Normal reminder") },
	{ value: "due", title: translate("Due reminder") },
	{ value: "broken", title: translate("Broken promise reminder") },
	{ value: "strict", title: translate("Firm reminder") },
	{ value: "statement", title: translate("Statement") },
	{ value: "confirmation", title: translate("Promise confirmation") },
	{ value: "acknowledgment", title: translate("Receipt acknowledgment") },
	{ value: "recurring-shortfall", title: translate("Recurring shortfall") },
];
const language = ref("en");
const template = ref("normal");
const commitment = ref<string | null>(null);
const paymentEntry = ref<string | null>(null);
const preview = ref<Preview | null>(null);
const receiptOptions = ref<string[]>([]);
const loading = ref(false);
const copied = ref(false);
const error = ref("");
const needsCommitment = computed(() => ["due", "broken", "strict", "confirmation", "recurring-shortfall"].includes(template.value));
const commitmentOptions = computed(() => props.commitments
	.filter((row) => ["Due", "Upcoming", "Partial", "Broken", "Partial Overdue"].includes(row.status))
	.map((row) => ({ title: row.purpose, value: row.name })));
const whatsappUrl = computed(() => preview.value?.whatsapp_number
	? `https://wa.me/${preview.value.whatsapp_number}?${new URLSearchParams({ text: preview.value.text })}` : "");
let generation = 0;

async function loadPreview() {
	if (!props.online || loading.value) return;
	const request = ++generation;
	loading.value = true;
	preview.value = null;
	error.value = "";
	try {
		const result = await api.call<Preview>("posawesome.posawesome.api.recovery_reminders.preview_reminder", {
			account: props.account, language: language.value, template: template.value,
			commitment: needsCommitment.value ? commitment.value : undefined,
			payment_entry: template.value === "acknowledgment" ? paymentEntry.value : undefined,
		}, { type: "GET", freeze: false });
		if (request === generation) preview.value = result;
	} catch {
		if (request === generation) error.value = translate("The reminder could not be previewed. Check the selected records and permissions.");
	} finally {
		if (request === generation) loading.value = false;
	}
}
async function copy() {
	if (!preview.value) return;
	try {
		await navigator.clipboard.writeText(preview.value.text);
		copied.value = true;
	} catch {
		error.value = translate("Clipboard is unavailable. Select and copy the message text.");
	}
}

watch([language, template, commitment, paymentEntry, open], () => {
	generation++;
	preview.value = null;
	loading.value = false;
	copied.value = false;
	error.value = "";
});
watch(template, async (value) => {
	if (value !== "acknowledgment") return;
	try {
		const rows = await api.call<{ name: string; docstatus: number }[]>(
			"posawesome.posawesome.api.recovery_allocation.list_receipts",
			{ account: props.account }, { type: "GET", freeze: false },
		);
		receiptOptions.value = rows.filter((row) => row.docstatus === 1).map((row) => row.name);
	} catch {
		if (template.value === value) error.value = translate("Receipt history could not be loaded.");
	}
});
</script>
