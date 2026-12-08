<template>
	<section class="inventory-workspace" aria-labelledby="inventory-workspace-title">
		<h1 id="inventory-workspace-title">{{ translate("Inventory") }}</h1>
		<div class="inventory-filters">
			<v-select v-model="company" :items="companies" :label="translate('Company')" density="compact" />
			<v-select v-model="warehouse" :items="context?.warehouses ?? []" :label="translate('Warehouse')" density="compact" />
			<v-text-field v-model="search" :label="translate('Item name or code')" density="compact" />
			<v-switch v-model="lowStockOnly" :label="translate('Nonpositive projected stock')" density="compact" />
		</div>
		<div class="inventory-actions">
			<v-btn v-if="context?.can_create_item" variant="text" @click="newDocument('Item')">{{ translate("New item") }}</v-btn>
			<v-btn v-if="warehouse && context?.can_create_stock_entry" variant="text" @click="newDocument('Stock Entry')">
				{{ translate("New stock entry") }}
			</v-btn>
			<v-btn v-if="warehouse && context?.can_create_reconciliation" variant="text" @click="newDocument('Stock Reconciliation')">
				{{ translate("New stock reconciliation") }}
			</v-btn>
			<v-btn v-if="warehouse && context?.can_view_ledger" variant="text" :href="ledgerUrl">
				{{ translate("Stock ledger") }}
			</v-btn>
		</div>
		<v-progress-linear v-if="loading" indeterminate />
		<v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
		<v-table v-if="items.length" density="compact">
			<thead><tr>
				<th scope="col">{{ translate("Item") }}</th><th scope="col">{{ translate("Stock UOM") }}</th>
				<th scope="col">{{ translate("Actual") }}</th><th scope="col">{{ translate("Reserved") }}</th>
				<th scope="col">{{ translate("Projected") }}</th><th scope="col">{{ translate("Tracking") }}</th><th scope="col">{{ translate("Actions") }}</th>
			</tr></thead>
			<tbody>
				<tr v-for="row in items" :key="row.name">
					<td><a :href="`/app/item/${encodeURIComponent(row.name)}`">{{ row.item_name || row.name }}</a><br>{{ row.name }}</td>
					<td>{{ row.stock_uom }}</td><td>{{ row.stock?.actual_qty ?? "—" }}</td>
					<td>{{ row.stock?.reserved_qty ?? "—" }}</td><td>{{ row.stock?.projected_qty ?? "—" }}</td>
					<td>{{ [row.has_batch_no ? translate("Batch") : "", row.has_serial_no ? translate("Serial") : ""].filter(Boolean).join(" · ") }}</td>
					<td><v-btn variant="text" size="small" @click="loadDetail(row)">{{ translate("Details") }}</v-btn></td>
				</tr>
			</tbody>
		</v-table>
		<p v-else-if="warehouse && !loading && !error && nextStart === null">{{ translate("No items match the search.") }}</p>
		<v-btn v-if="nextStart !== null" variant="text" :loading="loading" @click="loadStock(nextStart)">{{ translate("Load more") }}</v-btn>
		<section v-if="selected" class="inventory-detail" aria-labelledby="inventory-detail-title">
			<h2 id="inventory-detail-title">{{ selected.item_name || selected.name }}</h2>
			<v-progress-linear v-if="detailLoading" indeterminate />
			<v-alert v-if="detailError" type="error" variant="tonal">{{ translate("Item details could not be loaded.") }}</v-alert>
			<div class="inventory-actions">
				<v-btn v-if="context?.can_view_sales_history" :href="historyUrl('Item-wise Sales Register')" variant="text">
					{{ translate("Sales history") }}
				</v-btn>
				<v-btn v-if="context?.can_view_purchase_history" :href="historyUrl('Item-wise Purchase Register')" variant="text">
					{{ translate("Purchase history") }}
				</v-btn>
			</div>
			<template v-if="detail">
				<p v-for="rule in detail.reorder" :key="`${rule.level}-${rule.quantity}`">
					{{ translate("Reorder level") }} {{ rule.level }} · {{ translate("Reorder quantity") }} {{ rule.quantity }}
					<strong v-if="selected.stock && selected.stock.projected_qty < rule.level"> · {{ translate("Below reorder level") }}</strong>
				</p>
				<ul v-if="detail.barcodes.length"><li v-for="row in detail.barcodes" :key="row.barcode">{{ row.barcode }} · {{ row.uom }}</li></ul>
				<h3 v-if="detail.prices?.length">{{ translate("Price list entries") }}</h3>
				<ul v-if="detail.prices?.length">
					<li v-for="row in detail.prices" :key="row.name">
						<a :href="`/app/item-price/${encodeURIComponent(row.name)}`">{{ row.price_list }}</a>
						· {{ row.price_list_rate }} {{ row.currency }} · {{ row.uom }}
					</li>
				</ul>
				<h3 v-if="detail.batches?.length">{{ translate("Warehouse batches") }}</h3>
				<ul v-if="detail.batches?.length">
					<li v-for="row in detail.batches" :key="row.name">
						<a :href="`/app/batch/${encodeURIComponent(row.name)}`">{{ row.name }}</a>
						· {{ row.quantity }} <template v-if="row.expiry_date">· {{ translate("Expires") }} {{ row.expiry_date }}</template>
					</li>
				</ul>
				<h3 v-if="detail.serials?.length">{{ translate("Warehouse serials") }}</h3>
				<ul v-if="detail.serials?.length">
					<li v-for="row in detail.serials" :key="row.name">
						<a :href="`/app/serial-no/${encodeURIComponent(row.name)}`">{{ row.name }}</a> · {{ translate(row.status) }}
					</li>
				</ul>
			</template>
		</section>
	</section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Context {
	warehouses: string[];
	can_create_item: boolean;
	can_create_stock_entry: boolean;
	can_view_ledger: boolean;
	can_create_reconciliation: boolean;
	can_view_sales_history: boolean;
	can_view_purchase_history: boolean;
}
interface ItemRow {
	name: string;
	item_name: string;
	stock_uom: string;
	has_batch_no: boolean;
	has_serial_no: boolean;
	stock: { actual_qty: number; reserved_qty: number; projected_qty: number } | null;
}

interface ItemDetail {
	reorder: { level: number; quantity: number }[];
	barcodes: { barcode: string; uom: string }[];
	prices: { name: string; price_list: string; price_list_rate: number; currency: string; uom: string }[] | null;
	batches: { name: string; quantity: number; expiry_date: string | null }[] | null;
	serials: { name: string; status: string }[] | null;
}
const selected = ref<ItemRow | null>(null);
const detail = ref<ItemDetail | null>(null);
const detailLoading = ref(false);
const detailError = ref(false);
let detailGeneration = 0;
const props = defineProps<{ companies: string[]; defaultCompany: string | null }>();
const company = ref(props.defaultCompany);
const warehouse = ref<string | null>(null);
const search = ref("");
const lowStockOnly = ref(false);
const context = ref<Context | null>(null);
const items = ref<ItemRow[]>([]);
const nextStart = ref<number | null>(null);
const loading = ref(false);
const error = ref("");
let generation = 0;
const ledgerUrl = computed(() => `/app/query-report/Stock%20Ledger?${new URLSearchParams({
	company: company.value ?? "", warehouse: JSON.stringify([warehouse.value ?? ""]),
})}`);

function newDocument(doctype: "Item" | "Stock Entry" | "Stock Reconciliation") {
	const desk = globalThis.frappe as { new_doc?: (doctype: string, values: Record<string, string>) => void };
	if (!navigator.onLine || !desk?.new_doc) {
		error.value = translate("Connect to ERPNext Desk to create an inventory document.");
		return;
	}
	desk.new_doc(doctype, doctype === "Stock Entry"
		? { company: company.value ?? "", from_warehouse: warehouse.value ?? "" }
		: doctype === "Stock Reconciliation" ? { company: company.value ?? "" } : { is_stock_item: "1" });
}

function historyUrl(report: "Item-wise Sales Register" | "Item-wise Purchase Register") {
	return `/app/query-report/${encodeURIComponent(report)}?${new URLSearchParams({
		company: company.value ?? "", item_code: selected.value?.name ?? "",
		...(report === "Item-wise Sales Register" ? { warehouse: warehouse.value ?? "" } : {}),
	})}`;
}

async function loadDetail(row: ItemRow) {
	const request = ++detailGeneration;
	selected.value = row;
	detail.value = null;
	detailLoading.value = true;
	detailError.value = false;
	try {
		const result = await api.call<ItemDetail>("posawesome.posawesome.api.inventory_workspace.get_item_stock_detail",
			{ company: company.value, warehouse: warehouse.value, item_code: row.name }, { type: "GET", freeze: false });
		if (request === detailGeneration) detail.value = result;
	} catch {
		if (request === detailGeneration) detailError.value = true;
	} finally {
		if (request === detailGeneration) detailLoading.value = false;
	}
}

async function loadStock(start: number | null = 0) {
	if (!company.value || !warehouse.value || start === null) return;
	const request = ++generation;
	loading.value = true;
	error.value = "";
	try {
		const response = await api.call<{ items: ItemRow[]; next_start: number | null }>(
			"posawesome.posawesome.api.inventory_workspace.list_stock",
			{ company: company.value, warehouse: warehouse.value, search: search.value, start, low_stock_only: lowStockOnly.value ? 1 : 0 },
			{ type: "GET", freeze: false },
		);
		if (request !== generation) return;
		items.value = start ? [...items.value, ...response.items] : response.items;
		nextStart.value = response.next_start;
	} catch {
		if (request === generation) error.value = translate("Warehouse stock could not be loaded.");
	} finally {
		if (request === generation) loading.value = false;
	}
}

watch(company, async (value, _old, cleanup) => {
	let active = true;
	cleanup(() => { active = false; });
	++generation;
	warehouse.value = null;
	context.value = null;
	error.value = "";
	if (!value) return;
	try {
		const result = await api.call<Context>("posawesome.posawesome.api.inventory_workspace.get_inventory_context",
			{ company: value }, { type: "GET", freeze: false });
		if (!active) return;
		context.value = result;
		warehouse.value = result.warehouses.length === 1 ? result.warehouses[0] ?? null : null;
	} catch {
		if (active) error.value = translate("Inventory access could not be loaded.");
	}
}, { immediate: true });
watch([company, warehouse, search, lowStockOnly], (_value, _old, cleanup) => {
	++generation;
	++detailGeneration;
	selected.value = null;
	detail.value = null;
	items.value = [];
	nextStart.value = null;
	loading.value = false;
	const timer = window.setTimeout(() => void loadStock(), 180);
	cleanup(() => window.clearTimeout(timer));
});
</script>

<style scoped>
.inventory-workspace { padding: 16px; }
.inventory-workspace h1 { font-size: 1.375rem; }
.inventory-filters { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); margin-top: 12px; }
.inventory-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.inventory-detail { margin-block: 16px; }
.inventory-detail h2 { font-size: 1.125rem; }
.inventory-detail h3 { font-size: 1rem; margin-top: 8px; }
.inventory-detail ul { padding-inline-start: 20px; }
</style>
