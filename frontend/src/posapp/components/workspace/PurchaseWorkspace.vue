<template>
	<section class="purchase-workspace" aria-labelledby="purchase-workspace-title">
		<h1 id="purchase-workspace-title">{{ translate("Purchases") }}</h1>
		<div class="purchase-filters">
			<v-select v-model="company" :items="companies" :label="translate('Company')" density="compact" />
			<v-select v-model="documentType" :items="typeOptions" :label="translate('Document type')" density="compact" />
			<v-select v-model="view" :items="views" :label="translate('View')" density="compact" />
			<v-text-field v-model="search" :label="translate('Document or supplier name')" density="compact" />
		</div>
		<p v-if="supplier">{{ translate("Supplier") }}: {{ supplier }}</p>
		<v-btn v-if="canCreate && company" variant="text" @click="createDocument">{{ translate("New purchase document") }}</v-btn>
		<v-progress-linear v-if="loading" indeterminate />
		<v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
		<v-table v-if="rows.length" density="compact">
			<thead><tr>
				<th scope="col">{{ translate("Document") }}</th><th scope="col">{{ translate("Supplier") }}</th>
				<th scope="col">{{ translate("Date") }}</th><th scope="col">{{ translate("Status") }}</th>
				<th v-if="documentType === 'Purchase Order'" scope="col">{{ translate("Received / billed") }}</th>
				<th scope="col">{{ translate("Total") }}</th>
			</tr></thead>
			<tbody>
				<tr v-for="row in rows" :key="row.name">
					<td><a :href="documentUrl(row.name)">{{ row.name }}</a>
						<template v-if="row.return_against"> · {{ translate("Return against") }}
							<a :href="documentUrl(row.return_against)">{{ row.return_against }}</a>
						</template>
					</td>
					<td>{{ row.supplier_name || row.supplier }}</td><td>{{ row.document_date }}</td>
					<td>{{ translate(row.status) }}</td>
					<td v-if="documentType === 'Purchase Order'">{{ row.per_received ?? 0 }}% / {{ row.per_billed ?? 0 }}%</td>
					<td>{{ row.grand_total }} {{ row.currency }}</td>
				</tr>
			</tbody>
		</v-table>
		<p v-else-if="company && !loading && !error">{{ translate("No purchase documents match the filters.") }}</p>
		<v-btn v-if="nextStart !== null" variant="text" :loading="loading" @click="load(nextStart)">{{ translate("Load more") }}</v-btn>
	</section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface PurchaseRow {
	name: string;
	supplier: string;
	supplier_name: string;
	document_date: string;
	status: string;
	grand_total: number;
	currency: string;
	per_received?: number;
	per_billed?: number;
	return_against?: string;
}
const props = defineProps<{ companies: string[]; defaultCompany: string | null; purchaseTypes: string[]; initialSupplier?: string }>();
const company = ref(props.defaultCompany);
const documentType = ref(props.purchaseTypes[0] ?? "Purchase Order");
const supplier = computed(() => company.value === props.defaultCompany ? props.initialSupplier : undefined);
const typeOptions = props.purchaseTypes.map((value) => ({ value, title: translate(value) }));
const view = ref("all");
const search = ref("");
const rows = ref<PurchaseRow[]>([]);
const nextStart = ref<number | null>(null);
const canCreate = ref(false);
const loading = ref(false);
const error = ref("");
let generation = 0;
const views = computed(() => [
	{ value: "all", title: translate("All documents") },
	...(documentType.value === "Purchase Order" ? [
		{ value: "pending-receipt", title: translate("Pending receipt") },
		{ value: "pending-bill", title: translate("Pending billing") },
	] : [{ value: "returns", title: translate("Returns") }]),
]);

function documentUrl(name: string) {
	return `/app/${documentType.value.toLowerCase().replaceAll(" ", "-")}/${encodeURIComponent(name)}`;
}
function createDocument() {
	const desk = globalThis.frappe as { new_doc?: (doctype: string, options: Record<string, string>) => void };
	if (!navigator.onLine || !desk?.new_doc || !company.value) {
		error.value = translate("Connect to ERPNext Desk to create a purchase document.");
		return;
	}
	desk.new_doc(documentType.value, {
		company: company.value, ...(supplier.value ? { supplier: supplier.value } : {}),
	});
}
async function load(start: number | null = 0) {
	if (!company.value || start === null) return;
	const request = ++generation;
	loading.value = true;
	error.value = "";
	try {
		const result = await api.call<{ documents: PurchaseRow[]; next_start: number | null; can_create: boolean }>(
			"posawesome.posawesome.api.purchase_workspace.list_purchase_documents",
			{ company: company.value, doctype: documentType.value, supplier: supplier.value, view: view.value, search: search.value, start },
			{ type: "GET", freeze: false },
		);
		if (request !== generation) return;
		rows.value = start ? [...rows.value, ...result.documents] : result.documents;
		nextStart.value = result.next_start;
		canCreate.value = result.can_create;
	} catch {
		if (request === generation) error.value = translate("Purchase documents could not be loaded.");
	} finally {
		if (request === generation) loading.value = false;
	}
}

watch(documentType, () => { view.value = "all"; });
watch([company, documentType, view, search], (_value, _old, cleanup) => {
	++generation;
	rows.value = [];
	nextStart.value = null;
	canCreate.value = false;
	loading.value = false;
	error.value = "";
	const timer = window.setTimeout(() => void load(), 180);
	cleanup(() => window.clearTimeout(timer));
}, { immediate: true });
</script>

<style scoped>
.purchase-workspace { padding: 16px; }
.purchase-workspace h1 { font-size: 1.375rem; }
.purchase-filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 12px; margin-top: 12px; }
</style>
