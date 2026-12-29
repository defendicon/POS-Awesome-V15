<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { TerminalHost } from "./terminalHost";
import { submitDigitalInvoice } from "../offline/terminal/fbr.mjs";

// FBR/PRA submission queue (Settings → Digital invoicing). Every
// sale made while digital invoicing is on lands here as Pending;
// submitting POSTs the stored payload to the configured endpoint
// with the saved token. Failures stay queued with a clear message.
const props = defineProps<{
	host: TerminalHost;
	settings: Record<string, any>;
}>();
const entries = ref<any[]>([]);
const revision = ref(-1);
const busy = ref(false);
const message = ref("");
const queue = computed(() => entries.value.filter((r) => r.kind === "DigitalInvoices").reverse());
const pendingCount = computed(() => queue.value.filter((r) => r.status !== "Submitted").length);

async function load() {
	const result = await props.host.standalone!({ op: "records" });
	if (result.error || !result.value) throw Error(result.error || "Unable to open the queue.");
	const book = result.value as any;
	entries.value = book.entries;
	revision.value = book.revision;
}
async function act(fn: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	message.value = "";
	try {
		await fn();
	} catch (e) {
		message.value = e instanceof Error ? e.message : "Submission failed.";
	} finally {
		busy.value = false;
	}
}
async function submit(row: any) {
	let payload: any;
	try {
		payload = JSON.parse(row.data);
	} catch {
		throw Error("Queued payload for " + row.reference + " is unreadable.");
	}
	const result = await submitDigitalInvoice({
		settings: props.settings,
		payload,
	});
	const updated = {
		...row,
		status: result.ok ? "Submitted" : "Failed",
		attempts: String(Number(row.attempts || 0) + 1),
		authorityNumber: result.ok ? result.authorityNumber : row.authorityNumber || "",
		message: String(result.message || "").slice(0, 120),
	};
	const saved = await props.host.standalone!({
		op: "records",
		kind: "DigitalInvoices",
		revision: revision.value,
		rows: [JSON.parse(JSON.stringify(updated))],
		update: true,
	});
	if (saved.error || !saved.value) throw Error(saved.error || "Unable to update the queue.");
	const book = saved.value as any;
	entries.value = book.entries;
	revision.value = book.revision;
	message.value = row.reference + ": " + result.message;
}
async function submitAll() {
	for (const row of queue.value.filter((r) => r.status !== "Submitted")) await submit(row);
}
onMounted(() => act(load));
</script>
<template>
	<div class="sa-form">
		<div class="sa-card-head">
			<h3 class="sa-section-title">
				<v-icon icon="mdi-cloud-upload-outline" />Submission queue
				<span v-if="pendingCount" class="sa-chip">{{ pendingCount }} waiting</span>
			</h3>
			<span class="sa-btn-row">
				<button
					type="button"
					class="sa-btn sa-btn--ghost sa-btn--sm"
					:disabled="busy"
					@click="act(load)"
				>
					Refresh queue
				</button>
				<button
					type="button"
					class="sa-btn sa-btn--soft sa-btn--sm"
					:disabled="busy || !pendingCount"
					@click="act(submitAll)"
				>
					Submit all waiting
				</button>
			</span>
		</div>
		<p v-if="message" role="status" class="sa-help" style="margin: 0">{{ message }}</p>
		<div v-if="queue.length" class="sa-rows">
			<div v-for="row in queue.slice(0, 50)" :key="row.reference" class="sa-row-item">
				<span>
					{{ row.mode }} · {{ row.reference }} · {{ row.date }}
					<small>
						{{ row.status }} · attempts {{ row.attempts
						}}{{ row.authorityNumber ? " · " + row.authorityNumber : ""
						}}{{ row.message ? " · " + row.message : "" }}
					</small>
				</span>
				<button
					v-if="row.status !== 'Submitted'"
					type="button"
					class="sa-btn sa-btn--soft sa-btn--sm"
					:disabled="busy"
					@click="act(() => submit(row))"
				>
					{{ row.status === "Failed" ? "Retry submission" : "Submit now" }}
				</button>
				<strong v-else class="sa-chip sa-chip--ok">Submitted</strong>
			</div>
		</div>
		<p v-else class="sa-help">
			No digital invoices queued yet. Sales queue here automatically while FBR/PRA mode is on.
		</p>
	</div>
</template>
