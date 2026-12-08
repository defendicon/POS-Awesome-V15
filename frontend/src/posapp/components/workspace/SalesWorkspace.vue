<template>
	<section class="sales-workspace" aria-labelledby="sales-workspace-title">
		<header class="sales-header">
			<h1 id="sales-workspace-title">{{ translate("Sales Documents") }}</h1>
			<v-btn :to="workspaceModules.sales.to" color="info" size="small">
				{{ translate("New Sale") }}
			</v-btn>
		</header>
		<div class="sales-filters">
			<v-text-field
				v-model="search"
				:label="translate('Document or customer')"
				prepend-inner-icon="mdi-magnify"
				density="compact"
				variant="outlined"
				hide-details
				clearable
			/>
			<v-select
				v-model="doctype"
				:items="documentTypes"
				:label="translate('Document type')"
				density="compact"
				variant="outlined"
				hide-details
			/>
		</div>
		<v-progress-linear v-if="loading" indeterminate :aria-label="translate('Loading sales documents')" />
		<v-alert v-else-if="failed" type="error" variant="tonal">
			{{ translate("Unable to load sales documents for this POS Profile.") }}
			<v-btn variant="text" @click="refresh += 1">{{ translate("Retry") }}</v-btn>
		</v-alert>
		<template v-else>
			<div class="sales-results">
				<v-table density="compact">
					<thead>
						<tr>
							<th>{{ translate("Document") }}</th>
							<th>{{ translate("Customer") }}</th>
							<th>{{ translate("Date") }}</th>
							<th>{{ translate("Status") }}</th>
							<th class="text-end">{{ translate("Total") }}</th>
							<th v-if="isInvoice" class="text-end">{{ translate("Outstanding") }}</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="invoice in rows" :key="invoice.name">
							<td>
								<v-btn variant="text" size="small" @click="selected = invoice">
									{{ invoice.name }}
								</v-btn>
							</td>
							<td>{{ invoice.customer_name || invoice.customer }}</td>
							<td>{{ invoice.posting_date || invoice.transaction_date }}</td>
							<td>{{ translate(invoice.status) }}</td>
							<td class="text-end">
								{{ formatAmount(invoice.grand_total, invoice.currency) }}
							</td>
							<td v-if="isInvoice" class="text-end">
								{{ formatAmount(invoice.outstanding_amount, invoice.currency) }}
							</td>
						</tr>
						<tr v-if="!rows.length">
							<td :colspan="isInvoice ? 6 : 5">
								{{ translate("No matching sales documents found.") }}
							</td>
						</tr>
					</tbody>
				</v-table>
				<aside v-if="selected" class="sales-preview" :aria-label="translate('Document preview')">
					<div class="sales-header">
						<strong>{{ selected.name }}</strong>
						<v-btn
							icon="mdi-close"
							size="small"
							variant="text"
							:aria-label="translate('Close preview')"
							@click="selected = null"
						/>
					</div>
					<p>{{ selected.customer_name || selected.customer }}</p>
					<v-list v-if="selected.item_preview?.length" density="compact">
						<v-list-item v-for="item in selected.item_preview" :key="item.idx">
							<v-list-item-title>{{ item.item_name || item.item_code }}</v-list-item-title>
							<v-list-item-subtitle>{{ item.qty }} {{ item.uom }}</v-list-item-subtitle>
							<template v-if="item.item_code && authorizedProfile && authorizedCompany" #append>
								<v-btn
									icon="mdi-history"
									size="small"
									variant="text"
									:aria-label="
										translate('Sales history for {0}', [item.item_name || item.item_code])
									"
									@click="historyItem = item"
								/>
							</template>
						</v-list-item>
					</v-list>
					<p v-if="selected.items_count > (selected.item_preview?.length ?? 0)">
						{{ translate("{0} items on document", [selected.items_count]) }}
					</p>
					<v-btn :href="documentDeskUrl(selected.name)" variant="text" color="info">
						{{ translate("Open document") }}
					</v-btn>
					<v-btn
						v-if="isInvoice && receiptProfile"
						:loading="actionBusy"
						variant="text"
						@click="printSelected"
					>
						{{ translate("Print receipt") }}
					</v-btn>
					<v-btn
						v-for="action in selected.workspace_actions"
						:key="action"
						:loading="actionBusy"
						variant="text"
						@click="openConversion(action)"
					>
						{{ translate(conversionLabels[action]) }}
					</v-btn>
				</aside>
			</div>
			<div class="sales-pagination">
				<v-btn variant="text" :disabled="page === 0" @click="page -= 1">{{
					translate("Previous")
				}}</v-btn>
				<span aria-live="polite">{{ translate("Page {0}", [page + 1]) }}</span>
				<v-btn variant="text" :disabled="!hasMore" @click="page += 1">{{ translate("Next") }}</v-btn>
			</div>
		</template>
		<SalesItemHistory
			v-if="historyItem && authorizedProfile && authorizedCompany"
			:key="historyItem.item_code"
			:item-code="historyItem.item_code"
			:item-name="historyItem.item_name"
			:profile-name="authorizedProfile"
			:company="authorizedCompany"
			:doctype="historyInvoiceType"
			@close="historyItem = null"
		/>
	</section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { workspaceModules } from "../../config/workspaceModules";
import api from "../../services/api";
import { printSalesReceipt } from "../../services/salesReceiptPrint";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import { translate } from "../../utils/translate";
import SalesItemHistory from "./SalesItemHistory.vue";

const documentConfigs = {
	"Sales Invoice": { slug: "sales-invoice" },
	"POS Invoice": { slug: "pos-invoice" },
	"Sales Order": { slug: "sales-order", source: "order" },
	Quotation: { slug: "quotation", source: "quote" },
	"Pending Dispatch": { slug: "sales-order", source: "order", pendingDispatch: true },
	"Delivery Note": { slug: "delivery-note", source: "delivery" },
} as const;
const documentTypes = Object.keys(documentConfigs).map((value) => ({ title: translate(value), value }));

const conversionLabels = {
	quote_to_order: "Draft Sales Order",
	order_to_delivery_note: "Draft Delivery Note",
	quote_to_invoice: "Prepare invoice in POS",
	order_to_invoice: "Prepare invoice in POS",
	delivery_to_invoice: "Prepare invoice in POS",
} as const;
type ConversionAction = keyof typeof conversionLabels;

interface SalesRow {
	name: string;
	customer: string;
	customer_name: string;
	posting_date?: string;
	transaction_date?: string;
	status: string;
	grand_total: number;
	outstanding_amount: number;
	currency: string;
	items_count: number;
	workspace_actions?: ConversionAction[];
	item_preview?: { idx: number; item_name: string; item_code: string; qty: number; uom: string }[];
}

const uiStore = useUIStore();
const router = useRouter();
const profile = computed(() => uiStore.posProfile?.name);
const search = ref<string | null>("");
const doctype = ref<keyof typeof documentConfigs>("Sales Invoice");
const isInvoice = computed(() => !("source" in documentConfigs[doctype.value]));
const page = ref(0);
const refresh = ref(0);
const loading = ref(true);
const failed = ref(false);
const hasMore = ref(false);
const rows = ref<SalesRow[]>([]);
const selected = ref<SalesRow | null>(null);
const receiptProfile = ref<Record<string, unknown> | null>(null);
const authorizedProfile = ref<string | null>(null);
const authorizedCompany = ref<string | null>(null);
const historyInvoiceType = ref<"Sales Invoice" | "POS Invoice">("Sales Invoice");
const historyItem = ref<{ item_code: string; item_name: string } | null>(null);
const actionBusy = ref(false);
const toast = useToastStore();

watch(
	[search, doctype, profile],
	() => {
		page.value = 0;
	},
	{ flush: "sync" },
);
watch(
	[search, doctype, profile, page, refresh],
	(values, previous, onCleanup) => {
		const [query, type, profileName, pageNumber] = values;
		const controller = new AbortController();
		selected.value = null;
		historyItem.value = null;
		rows.value = [];
		hasMore.value = false;
		receiptProfile.value = null;
		authorizedProfile.value = null;
		authorizedCompany.value = null;
		loading.value = true;
		failed.value = false;
		const timer = window.setTimeout(
			async () => {
				try {
					const config = documentConfigs[type];
					const scope = { pos_profile: profileName, search: query?.trim(), page: pageNumber };
					const result = await api.call<{
						rows: SalesRow[];
						has_more: boolean;
						receipt_profile?: Record<string, unknown>;
						pos_profile?: string;
						company?: string;
						invoice_doctype?: "Sales Invoice" | "POS Invoice";
					}>(
						"source" in config
							? "posawesome.posawesome.api.commercial_flow.search_sales_workspace_documents"
							: "posawesome.posawesome.api.submitted_invoice_edits.search_sales_workspace_invoices",
						"source" in config
							? {
									...scope,
									source: config.source,
									pending_dispatch: "pendingDispatch" in config ? 1 : 0,
								}
							: { ...scope, doctype: type },
						{ type: "GET", signal: controller.signal },
					);
					if (controller.signal.aborted) return;
					rows.value = result.rows;
					hasMore.value = result.has_more;
					receiptProfile.value = result.receipt_profile ?? null;
					authorizedProfile.value =
						result.pos_profile ?? String(result.receipt_profile?.name ?? "");
					authorizedCompany.value = result.company ?? String(result.receipt_profile?.company ?? "");
					historyInvoiceType.value =
						"source" in config
							? (result.invoice_doctype ?? "Sales Invoice")
							: type === "POS Invoice"
								? "POS Invoice"
								: "Sales Invoice";
				} catch (error) {
					if (controller.signal.aborted) return;
					console.error("Unable to load sales documents", error);
					failed.value = true;
				} finally {
					if (!controller.signal.aborted) loading.value = false;
				}
			},
			previous?.length && query !== previous[0] ? 250 : 0,
		);
		onCleanup(() => {
			window.clearTimeout(timer);
			controller.abort();
		});
	},
	{ immediate: true },
);

async function printSelected() {
	if (actionBusy.value || !selected.value || !receiptProfile.value) return;
	actionBusy.value = true;
	try {
		await printSalesReceipt({
			doctype: doctype.value,
			name: selected.value.name,
			profile: receiptProfile.value,
		});
	} catch (error) {
		console.error("Unable to print receipt", error);
		toast.show({ title: translate("Unable to print receipt"), color: "error" });
	} finally {
		actionBusy.value = false;
	}
}

async function openConversion(action: ConversionAction) {
	if (actionBusy.value || !selected.value?.workspace_actions?.includes(action) || !authorizedProfile.value)
		return;
	if (action === "quote_to_invoice" || action === "order_to_invoice" || action === "delivery_to_invoice") {
		if (!authorizedCompany.value) return;
		actionBusy.value = true;
		uiStore.pendingSalesConversion = {
			action,
			name: selected.value.name,
			profile: authorizedProfile.value,
			company: authorizedCompany.value,
		};
		try {
			const result = await router.push(workspaceModules.sales.to);
			if (result) uiStore.pendingSalesConversion = null;
		} catch (error) {
			uiStore.pendingSalesConversion = null;
			console.error("Unable to open POS", error);
			toast.show({ title: translate("Unable to open POS"), color: "error" });
		} finally {
			actionBusy.value = false;
		}
		return;
	}
	const desk = frappe as typeof frappe & {
		model: {
			open_mapped_doc(options: {
				method: string;
				source_name: string;
				args: { action: ConversionAction; pos_profile: string };
			}): Promise<unknown>;
		};
	};
	actionBusy.value = true;
	try {
		await desk.model.open_mapped_doc({
			method: "posawesome.posawesome.api.commercial_flow.map_sales_workspace_document",
			source_name: selected.value.name,
			args: { action, pos_profile: authorizedProfile.value },
		});
	} catch (error) {
		console.error("Unable to prepare draft document", error);
		toast.show({ title: translate("Unable to prepare draft document"), color: "error" });
	} finally {
		actionBusy.value = false;
	}
}

function documentDeskUrl(documentName: string) {
	const { slug } = documentConfigs[doctype.value];
	return `/app/${slug}/${encodeURIComponent(documentName)}`;
}

function formatAmount(amount: number, currency: string) {
	return `${Number(amount).toLocaleString(undefined, { maximumFractionDigits: 6 })} ${currency}`;
}
</script>

<style scoped>
.sales-workspace {
	padding: 14px;
}

.sales-header,
.sales-pagination {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
}

.sales-header h1 {
	font-size: 1.35rem;
}

.sales-filters,
.sales-results {
	display: flex;
	flex-wrap: wrap;
	gap: 10px;
	margin-block: 10px;
}

.sales-filters > *,
.sales-results > .v-table {
	flex: 1 1 20rem;
	min-width: 0;
}

.sales-preview {
	flex: 0 1 19rem;
	min-width: min(100%, 16rem);
	padding: 10px;
	border: 1px solid var(--pos-border);
	border-radius: 7px;
	background: var(--pos-card-bg);
}

.sales-pagination {
	justify-content: flex-end;
}
</style>
