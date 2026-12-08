<template>
	<section :class="{ 'workspace-home': view === 'home' }" :aria-labelledby="headings[view]">
		<h1 v-if="view === 'home'" id="workspace-home-title">{{ translate("Workspace Home") }}</h1>
		<v-btn v-if="view !== 'home'" variant="text" color="primary" @click="view = 'home'">
			{{ translate("Back to Workspace Home") }}
		</v-btn>
		<template v-else>
			<v-btn v-if="recoveryCompanies.length" variant="text" color="primary" @click="openRecovery()">
				{{ translate("Recovery Center") }}
			</v-btn>
			<v-btn v-if="inventoryAvailable" variant="text" color="primary" @click="view = 'inventory'">{{ translate("Inventory") }}</v-btn>
			<v-btn v-if="purchaseTypes.length" variant="text" color="primary" @click="openPurchase()">{{ translate("Purchases") }}</v-btn>
			<v-btn v-if="partyTypes.length" variant="text" color="primary" @click="view = 'parties'">{{ translate("Parties") }}</v-btn>
		</template>
		<RecoveryCenter v-if="view === 'recovery'" :companies="recoveryCompanies"
			:default-company="recoveryCompany" :initial-customer="recoveryCustomer" />
		<InventoryWorkspace v-else-if="view === 'inventory'" :companies="companies" :default-company="company" />
		<PartiesWorkspace v-else-if="view === 'parties'" :companies="companies" :default-company="company"
			:party-types="partyTypes" :recovery-companies="recoveryCompanies" :purchase-available="Boolean(purchaseTypes.length)"
			@recovery="openRecovery" @purchase="openPurchase" />
		<PurchaseWorkspace v-else-if="view === 'purchase'" :companies="companies" :default-company="purchaseCompany"
			:purchase-types="purchaseTypes" :initial-supplier="purchaseSupplier" />
		<template v-else>
			<v-progress-linear v-if="loading" indeterminate :aria-label="translate('Loading workspace')" />
			<v-alert v-else-if="failed" type="error" variant="tonal">
				{{ translate("Workspace access could not be loaded.") }}
				<v-btn variant="text" @click="loadContext">{{ translate("Retry") }}</v-btn>
			</v-alert>
			<template v-else-if="companies.length && destinations.length">
				<v-select
					v-model="company"
					:items="companies"
					:label="translate('Company')"
					density="compact"
					variant="outlined"
					hide-details
					class="workspace-company"
				/>
				<v-list v-if="company" density="compact" nav>
					<v-list-item
						v-for="destination in destinations"
						:key="destination.path"
						:href="destinationUrl(destination.path)"
						:title="translate(destination.label)"
						append-icon="mdi-chevron-right"
					/>
				</v-list>
			</template>
			<p v-else>{{ translate("No company and document access is available for this workspace.") }}</p>
		</template>
	</section>
</template>

<script setup lang="ts">
import { defineAsyncComponent, onMounted, ref } from "vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";

interface Destination {
	label: string;
	path: string;
}

interface WorkspaceContext {
	companies: string[];
	default_company: string | null;
	destinations: Destination[];
	inventory_available: boolean;
	party_types: ("Customer" | "Supplier")[];
	purchase_types: string[];
}

const RecoveryCenter = defineAsyncComponent(() => import("./RecoveryCenter.vue"));
const InventoryWorkspace = defineAsyncComponent(() => import("./InventoryWorkspace.vue"));
const PurchaseWorkspace = defineAsyncComponent(() => import("./PurchaseWorkspace.vue"));
const PartiesWorkspace = defineAsyncComponent(() => import("./PartiesWorkspace.vue"));
const headings = {
	home: "workspace-home-title", recovery: "recovery-center-title",
	inventory: "inventory-workspace-title", parties: "parties-workspace-title", purchase: "purchase-workspace-title",
};
const view = ref<keyof typeof headings>("home");
const purchaseTypes = ref<string[]>([]);
const purchaseCompany = ref<string | null>(null);
const purchaseSupplier = ref("");
const partyTypes = ref<WorkspaceContext["party_types"]>([]);
const inventoryAvailable = ref(false);
const recoveryCompany = ref<string | null>(null);
const recoveryCustomer = ref("");
const recoveryCompanies = ref<string[]>([]);
const recoveryDefault = ref<string | null>(null);
const companies = ref<string[]>([]);
const destinations = ref<Destination[]>([]);
const company = ref<string | null>(null);
const loading = ref(true);
const failed = ref(false);

async function loadContext() {
	loading.value = true;
	failed.value = false;
	try {
		const context = await api.call<WorkspaceContext>(
			"posawesome.posawesome.api.workspace.get_workspace_context",
			{},
			{ type: "GET", freeze: false },
		);
		companies.value = context.companies;
		destinations.value = context.destinations;
		inventoryAvailable.value = context.inventory_available;
		partyTypes.value = context.party_types ?? [];
		purchaseTypes.value = context.purchase_types ?? [];
		company.value =
			context.default_company ??
			(context.companies.length === 1 ? (context.companies[0] ?? null) : null);
	} catch (error) {
		console.error("Unable to load workspace context", error);
		failed.value = true;
	} finally {
		loading.value = false;
	}
}

function openPurchase(selectedCompany?: string, supplier = "") {
	purchaseCompany.value = selectedCompany ?? company.value;
	purchaseSupplier.value = supplier;
	view.value = "purchase";
}

function openRecovery(company?: string, customer = "") {
	recoveryCompany.value = company ?? recoveryDefault.value;
	recoveryCustomer.value = customer;
	view.value = "recovery";
}

function destinationUrl(path: string) {
	return `${path}?${new URLSearchParams({ company: company.value ?? "" })}`;
}

async function loadRecoveryAccess() {
	try {
		const context = await api.call<Pick<WorkspaceContext, "companies" | "default_company">>(
			"posawesome.posawesome.api.recovery.get_recovery_context", {}, { type: "GET", freeze: false },
		);
		recoveryCompanies.value = context.companies;
		recoveryDefault.value = context.default_company;
	} catch (error) {
		console.warn("Unable to load recovery access", error);
	}
}

onMounted(() => {
	void loadContext();
	void loadRecoveryAccess();
});
</script>

<style scoped>
.workspace-home {
	padding: 16px;
	max-width: 52rem;
}

.workspace-home h1 {
	font-size: 1.375rem;
	margin-block-end: 12px;
}

.workspace-company {
	max-width: 24rem;
	margin-block-end: 8px;
}
</style>
