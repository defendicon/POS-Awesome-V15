<template>
	<section class="parties-workspace" aria-labelledby="parties-workspace-title">
		<h1 id="parties-workspace-title">{{ translate("Parties") }}</h1>
		<div class="party-filters">
			<v-select v-model="company" :items="companies" :label="translate('Company')" density="compact" />
			<v-select v-model="partyType" :items="types" :label="translate('Party type')" density="compact" />
			<v-text-field v-model="search" :label="translate('Name or ID')" density="compact" />
		</div>
		<v-btn v-if="canCreate" variant="text" @click="newParty">{{ translate(partyType === "Customer" ? "New customer" : "New supplier") }}</v-btn>
		<v-progress-linear v-if="loading" indeterminate />
		<v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
		<div class="party-columns">
			<aside :aria-label="translate('Party directory')">
				<v-list density="compact">
					<v-list-item v-for="row in rows" :key="row.name" :title="row.display_name"
						:subtitle="[row.name, row.party_group].filter(Boolean).join(' · ')"
						:active="selected === row.name" @click="loadDetail(row.name)" />
				</v-list>
				<p v-if="company && !loading && !rows.length && !error">{{ translate("No parties match the search.") }}</p>
				<v-btn v-if="nextStart !== null" variant="text" :loading="loading" @click="load(nextStart)">{{ translate("Load more") }}</v-btn>
			</aside>
			<section v-if="selected" :aria-label="translate('Party details')">
				<v-progress-linear v-if="detailLoading" indeterminate />
				<template v-if="detail">
					<h2>{{ detail.display_name || detail.name }}</h2>
					<dl class="party-details">
						<template v-if="detail.mobile"><dt>{{ translate("Mobile") }}</dt><dd>{{ detail.mobile }}</dd></template>
						<template v-if="detail.email"><dt>{{ translate("Email") }}</dt><dd>{{ detail.email }}</dd></template>
						<template v-if="detail.credit_limit != null && detail.currency">
							<dt>{{ translate("Credit limit") }}</dt><dd>{{ money(detail.credit_limit, detail.currency) }}</dd>
						</template>
						<template v-for="(amount, currency) in detail.balances" :key="currency">
							<dt>{{ translate("Open invoices") }}</dt><dd>{{ money(amount, currency) }}</dd>
						</template>
					</dl>
					<div class="party-actions">
						<v-btn :href="partyUrl" variant="text">{{ translate("Open party") }}</v-btn>
						<v-btn v-if="detail.address" :href="`/app/address/${encodeURIComponent(detail.address)}`" variant="text">{{ translate("Primary address") }}</v-btn>
						<v-btn v-if="phone" :href="`tel:${phone}`" variant="text">{{ translate("Call") }}</v-btn>
						<v-btn v-if="phone?.startsWith('+')" :href="`https://wa.me/${phone.slice(1)}`" target="_blank" rel="noopener noreferrer" variant="text">
							{{ translate("WhatsApp") }}
						</v-btn>
						<v-btn v-if="detail.can_view_invoices" :href="invoiceUrl" variant="text">{{ translate("Invoice history") }}</v-btn>
						<v-btn v-if="detail.can_view_payments" :href="paymentUrl" variant="text">{{ translate("Payment history") }}</v-btn>
						<v-btn v-if="detail.can_view_statement" :href="reportUrl('General Ledger')" variant="text">{{ translate("Statement") }}</v-btn>
						<v-btn v-if="detail.can_view_aging" :href="reportUrl(partyType === 'Customer' ? 'Accounts Receivable' : 'Accounts Payable')" variant="text">
							{{ translate("Outstanding report") }}
						</v-btn>
						<v-btn v-if="partyType === 'Supplier' && company && purchaseAvailable" variant="text"
							@click="emit('purchase', company, detail.name)">{{ translate("Purchase history") }}</v-btn>
						<v-btn v-if="partyType === 'Customer' && company && recoveryCompanies.includes(company)" variant="text"
							@click="emit('recovery', company, detail.name)">{{ translate("Recovery Center") }}</v-btn>
					</div>
				</template>
			</section>
		</div>
	</section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

type PartyType = "Customer" | "Supplier";
interface PartyRow { name: string; display_name: string; party_group: string }
interface PartyDetail extends PartyRow {
	mobile: string | null;
	email: string | null;
	address: string | null;
	balances: Record<string, number> | null;
	credit_limit: number | null;
	currency: string | null;
	can_view_invoices: boolean;
	can_view_payments: boolean;
	can_view_statement: boolean;
	can_view_aging: boolean;
}

const props = defineProps<{ companies: string[]; defaultCompany: string | null; partyTypes: PartyType[]; recoveryCompanies: string[]; purchaseAvailable: boolean }>();
const emit = defineEmits<{ recovery: [company: string, customer: string]; purchase: [company: string, supplier: string] }>();
const company = ref(props.defaultCompany);
const partyType = ref<PartyType>(props.partyTypes[0] ?? "Customer");
const types = computed(() => props.partyTypes.map((value) => ({ value, title: translate(value) })));
const search = ref("");
const rows = ref<PartyRow[]>([]);
const selected = ref<string | null>(null);
const detail = ref<PartyDetail | null>(null);
const canCreate = ref(false);
const loading = ref(false);
const detailLoading = ref(false);
const error = ref("");
const nextStart = ref<number | null>(null);
let generation = 0;
let detailGeneration = 0;

const partyUrl = computed(() => `/app/${partyType.value.toLowerCase()}/${encodeURIComponent(selected.value ?? "")}`);
const invoiceUrl = computed(() => `/app/${partyType.value === "Customer" ? "sales" : "purchase"}-invoice?${new URLSearchParams({
	company: company.value ?? "", [partyType.value.toLowerCase()]: selected.value ?? "",
})}`);
const paymentUrl = computed(() => `/app/payment-entry?${new URLSearchParams({
	company: company.value ?? "", party_type: partyType.value, party: selected.value ?? "",
})}`);
const phone = computed(() => {
	const value = detail.value?.mobile?.replace(/[\s()-]/g, "") ?? "";
	return /^\+?\d{7,15}$/.test(value) ? value : null;
});

function money(amount: number, currency: string) {
	return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
}
function reportUrl(report: string) {
	return `/app/query-report/${encodeURIComponent(report)}?${new URLSearchParams({
		company: company.value ?? "", party_type: partyType.value, party: JSON.stringify([selected.value ?? ""]),
	})}`;
}
function newParty() {
	const desk = globalThis.frappe as { new_doc?: (doctype: string) => void };
	if (!navigator.onLine || !desk?.new_doc) {
		error.value = translate("Connect to ERPNext Desk to create a party.");
		return;
	}
	desk.new_doc(partyType.value);
}
async function load(start: number | null = 0) {
	if (!company.value || start === null) return;
	const request = ++generation;
	loading.value = true;
	error.value = "";
	try {
		const result = await api.call<{ parties: PartyRow[]; next_start: number | null; can_create: boolean }>(
			"posawesome.posawesome.api.parties_workspace.list_parties",
			{ company: company.value, party_type: partyType.value, search: search.value, start },
			{ type: "GET", freeze: false },
		);
		if (request !== generation) return;
		rows.value = start ? [...rows.value, ...result.parties] : result.parties;
		nextStart.value = result.next_start;
		canCreate.value = result.can_create;
	} catch {
		if (request === generation) error.value = translate("The party directory could not be loaded.");
	} finally {
		if (request === generation) loading.value = false;
	}
}
async function loadDetail(party: string) {
	const request = ++detailGeneration;
	selected.value = party;
	detailLoading.value = true;
	detail.value = null;
	error.value = "";
	try {
		const result = await api.call<PartyDetail>("posawesome.posawesome.api.parties_workspace.get_party_detail",
			{ company: company.value, party_type: partyType.value, party }, { type: "GET", freeze: false });
		if (request === detailGeneration) detail.value = result;
	} catch {
		if (request === detailGeneration) error.value = translate("Party details could not be loaded.");
	} finally {
		if (request === detailGeneration) detailLoading.value = false;
	}
}
watch([company, partyType, search], (_value, _old, cleanup) => {
	++generation;
	++detailGeneration;
	selected.value = null;
	detail.value = null;
	rows.value = [];
	canCreate.value = false;
	loading.value = false;
	nextStart.value = null;
	error.value = "";
	const timer = window.setTimeout(() => void load(), 180);
	cleanup(() => window.clearTimeout(timer));
}, { immediate: true });
</script>

<style scoped>
.parties-workspace { padding: 16px; }
.parties-workspace h1 { font-size: 1.375rem; }
.parties-workspace h2 { font-size: 1.125rem; }
.party-filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 12px; margin-top: 12px; }
.party-columns { display: grid; grid-template-columns: minmax(12rem, 1fr) minmax(0, 2fr); gap: 16px; }
.party-details { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; }
.party-actions { display: flex; flex-wrap: wrap; }
@media (max-width: 680px) { .party-columns { grid-template-columns: minmax(0, 1fr); } }
</style>
