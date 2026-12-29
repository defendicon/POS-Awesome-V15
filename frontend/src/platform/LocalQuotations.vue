<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { TerminalHost } from "./terminalHost";

// Quotations module: estimates saved from Billing (Save quote) are
// managed here, separate from the sale screen. Converting loads the
// quote into the Billing cart; quotes never move stock or money until
// they become a sale.
const props = defineProps<{ admin: boolean; host: TerminalHost; settings: Record<string, any> }>();
const emit = defineEmits<{ convertQuote: [quote: Record<string, unknown>] }>();
type Row = Record<string, any>;
const book = ref<{ entries: Row[]; revision: number }>();
const busy = ref(false);
const error = ref("");
const notice = ref("");
const query = ref("");
const statusFilter = ref("Open");
const statuses = ["Open", "Converted", "Expired", "Cancelled", "All"];
const quotes = computed(() =>
	(book.value?.entries || [])
		.filter((r) => r.kind === "Quotes")
		.filter((r) => statusFilter.value === "All" || r.status === statusFilter.value)
		.filter((r) =>
			[r.reference, r.customer, r.date, r.status]
				.join(" ")
				.toLowerCase()
				.includes(query.value.trim().toLowerCase()),
		)
		.slice()
		.reverse(),
);
const openCount = computed(
	() => (book.value?.entries || []).filter((r) => r.kind === "Quotes" && r.status === "Open").length,
);
const money = (n: number) => n.toFixed(props.settings.precision);
function linesOf(q: Row) {
	try {
		return (JSON.parse(q.data).lines || []).length;
	} catch {
		return 0;
	}
}
async function load() {
	const result = await props.host.standalone!({ op: "billing" });
	if (result.error || !result.value) throw Error(result.error || "Unable to open quotations");
	book.value = result.value as { entries: Row[]; revision: number };
}
async function act(fn: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	error.value = "";
	try {
		await fn();
	} catch (e) {
		error.value = e instanceof Error ? e.message : "Unable to update quotation";
	} finally {
		busy.value = false;
	}
}
async function setStatus(q: Row, status: string) {
	const result = await props.host.standalone!({
		op: "billing",
		revision: book.value!.revision,
		quoteStatus: { reference: q.reference, status },
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to update quotation");
	book.value!.revision = (result.value as Row).revision;
	q.status = status;
	notice.value = "Quote " + q.reference + " marked " + status + ".";
}
onMounted(() => act(load));
</script>
<template>
	<section class="sa-form">
		<fieldset :disabled="busy" class="sa-form">
			<div class="sa-card">
				<div class="sa-card-head">
					<div>
						<h2 class="sa-section-title">
							<v-icon icon="mdi-file-document-outline" />Quotations
							<span class="sa-chip">{{ openCount }} open</span>
						</h2>
						<p class="sa-help" style="margin-top: 6px">
							Estimates saved from Billing with Save quote. Convert one to load it into the
							Billing cart; quotations do not move stock or money until they become a sale.
						</p>
					</div>
					<button class="sa-btn sa-btn--ghost" @click="act(load)">
						<v-icon icon="mdi-refresh" />Refresh
					</button>
				</div>
				<p v-if="error" class="sa-alert" role="alert">{{ error }}</p>
				<p v-if="notice" class="sa-notice" role="status">{{ notice }}</p>
				<div class="sa-toolbar">
					<div class="sa-action-chips" role="tablist" aria-label="Quote status">
						<button
							v-for="s in statuses"
							:key="s"
							type="button"
							class="sa-action-chip"
							:class="{ active: statusFilter === s }"
							@click="statusFilter = s"
						>
							{{ s }}
						</button>
					</div>
					<div class="sa-search-inline">
						<v-icon icon="mdi-magnify" />
						<input
							v-model="query"
							placeholder="Search quotations by reference or customer"
							type="search"
							aria-label="Search quotations"
						/>
					</div>
				</div>
			</div>

			<section class="sa-card">
				<div v-if="quotes.length" class="sa-rows">
					<div v-for="q in quotes" :key="q.reference" class="sa-row-item">
						<span>
							<strong>{{ q.reference }}</strong> · {{ q.date }} ·
							{{ q.customer || settings.customer }} · {{ linesOf(q) }}
							{{ linesOf(q) === 1 ? "item" : "items" }}
							<span class="sa-chip">{{ q.status }}</span>
						</span>
						<strong
							>{{ money(Number(q.total)) }}
							{{ settings.currencySymbol || settings.currency }}</strong
						>
						<span class="sa-btn-row">
							<button
								v-if="q.status === 'Open'"
								type="button"
								class="sa-btn sa-btn--soft sa-btn--sm"
								@click="emit('convertQuote', { ...q })"
							>
								Convert to sale
							</button>
							<button
								v-if="q.status === 'Open'"
								type="button"
								class="sa-btn sa-btn--ghost sa-btn--sm"
								@click="act(() => setStatus(q, 'Expired'))"
							>
								Expire
							</button>
							<button
								v-if="q.status === 'Open'"
								type="button"
								class="sa-btn sa-btn--ghost sa-btn--sm"
								@click="act(() => setStatus(q, 'Cancelled'))"
							>
								Cancel quote
							</button>
						</span>
					</div>
				</div>
				<div v-else class="sa-empty">
					<v-icon icon="mdi-file-document-outline" />
					<p style="margin: 0">
						No {{ statusFilter === "All" ? "" : statusFilter.toLowerCase() }} quotations yet.
						Build a cart in Billing and use Save quote.
					</p>
				</div>
			</section>
		</fieldset>
	</section>
</template>
<style scoped>
section,
fieldset {
	min-width: 0;
}
</style>
