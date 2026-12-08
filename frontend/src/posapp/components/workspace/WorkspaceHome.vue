<template>
	<section :class="{ 'workspace-home': view === 'home' }" :aria-labelledby="headings[view]">
		<WorkspaceSearch :company="company ?? recoveryDefault" :commands="commands" :shortcut="preferences.shortcut" @command="openCommand" @shortcut="setShortcut" />
		<h1 v-if="view === 'home'" id="workspace-home-title">{{ translate("Workspace Home") }}</h1>
		<v-btn v-if="view !== 'home'" variant="text" color="primary" @click="view = 'home'">
			{{ translate("Back to Workspace Home") }}
		</v-btn>
		<template v-else>
			<div v-if="favorites.length" class="workspace-links" :aria-label="translate('Favorites')">
				<strong>{{ translate("Favorites") }}</strong>
				<v-btn v-for="command in favorites" :key="command.key" variant="text" @click="openCommand(command.key)">
					{{ translate(command.title) }}
				</v-btn>
			</div>
			<div v-if="recent.length" class="workspace-links" :aria-label="translate('Recent modules')">
				<strong>{{ translate("Recent modules") }}</strong>
				<v-btn v-for="command in recent" :key="command.key" variant="text" @click="openCommand(command.key)">
					{{ translate(command.title) }}
				</v-btn>
			</div>
			<v-btn v-if="recoveryCompanies.length" variant="text" color="primary" @click="openRecovery()">
				{{ translate("Recovery Center") }}
			</v-btn>
			<v-btn v-if="inventoryAvailable" variant="text" color="primary" @click="view = 'inventory'">{{ translate("Inventory") }}</v-btn>
			<v-btn v-if="purchaseTypes.length" variant="text" color="primary" @click="openPurchase()">{{ translate("Purchases") }}</v-btn>
			<v-btn v-if="partyTypes.length" variant="text" color="primary" @click="view = 'parties'">{{ translate("Parties") }}</v-btn>
		</template>
		<v-btn v-if="view !== 'home' && preferenceKey" variant="text"
			:aria-pressed="preferences.favorites.includes(view)" @click="toggleFavorite">
			{{ translate(preferences.favorites.includes(view) ? "Remove favorite" : "Add favorite") }}
		</v-btn>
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
			<template v-else-if="companies.length">
				<v-select
					v-model="company"
					:items="companies"
					:label="translate('Company')"
					density="compact"
					variant="outlined"
					hide-details
					class="workspace-company"
				/>
				<v-menu v-if="company && quickCreate.length">
					<template #activator="{ props: menuProps }">
						<v-btn v-bind="menuProps" variant="tonal" prepend-icon="mdi-plus">{{ translate("Quick create") }}</v-btn>
					</template>
					<v-list density="compact">
						<v-list-item v-for="doctype in quickCreate" :key="doctype" :title="translate(doctype)" @click="createDraft(doctype)" />
					</v-list>
				</v-menu>
				<WorkspaceDrafts v-if="company" :key="`drafts-${company}`" :company="company" />
				<p v-if="draftNotice" role="status">{{ draftNotice }}</p>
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
import { computed, defineAsyncComponent, onMounted, ref, watch } from "vue";
import WorkspaceDrafts from "./WorkspaceDrafts.vue";
import WorkspaceSearch from "./WorkspaceSearch.vue";
import api from "../../services/api";
import { translate } from "../../utils/translate";
import {
	readWorkspacePreferences, workspacePreferenceKey, writeWorkspacePreferences, type WorkspaceShortcut,
} from "../../utils/workspacePreferences";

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
	quick_create: string[];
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
const quickCreate = ref<string[]>([]);
const draftNotice = ref("");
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

const commands = computed(() => [
	{ key: "home", title: "Workspace Home" },
	...(inventoryAvailable.value ? [{ key: "inventory", title: "Inventory" }] : []),
	...(partyTypes.value.length ? [{ key: "parties", title: "Parties" }] : []),
	...(purchaseTypes.value.length ? [{ key: "purchase", title: "Purchases" }] : []),
	...(recoveryCompanies.value.length ? [{ key: "recovery", title: "Recovery Center" }] : []),
]);
const preferenceKey = computed(() => workspacePreferenceKey(globalThis.frappe?.session?.user, company.value ?? recoveryDefault.value));
const preferences = ref(readWorkspacePreferences(""));
watch(preferenceKey, (key) => { preferences.value = readWorkspacePreferences(key); }, { immediate: true });
const favorites = computed(() => allowedPreferences(preferences.value.favorites));
const recent = computed(() => allowedPreferences(preferences.value.recent));
function allowedPreferences(keys: string[]) {
	return keys.flatMap((key) => commands.value.filter((command) => command.key === key && key !== "home"));
}
function updatePreferences() {
	writeWorkspacePreferences(preferenceKey.value, preferences.value);
}
function toggleFavorite() {
	const key = view.value;
	if (key === "home" || !preferenceKey.value) return;
	preferences.value.favorites = preferences.value.favorites.includes(key)
		? preferences.value.favorites.filter((entry) => entry !== key)
		: [key, ...preferences.value.favorites].slice(0, 8);
	updatePreferences();
}
function setShortcut(shortcut: WorkspaceShortcut) {
	preferences.value.shortcut = shortcut;
	updatePreferences();
}
watch(view, (key) => {
	if (key === "home" || !preferenceKey.value) return;
	preferences.value.recent = [key, ...preferences.value.recent.filter((entry) => entry !== key)].slice(0, 8);
	updatePreferences();
});

function openCommand(key: string) {
	if (!commands.value.some((command) => command.key === key)) return;
	if (key === "recovery") openRecovery();
	else if (key === "purchase") openPurchase();
	else if (key === "home" || key === "inventory" || key === "parties") view.value = key;
}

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
		quickCreate.value = context.quick_create ?? [];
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

function createDraft(doctype: string) {
	draftNotice.value = "";
	const desk = globalThis.frappe as { new_doc?: (type: string, args?: Record<string, string>) => void };
	if (!company.value || !quickCreate.value.includes(doctype)) return;
	if (!navigator.onLine || !desk?.new_doc) {
		draftNotice.value = translate("Connect to ERPNext Desk to create a document.");
		return;
	}
	desk.new_doc(doctype, ["Purchase Order", "Stock Entry"].includes(doctype) ? { company: company.value } : undefined);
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
.workspace-links { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
</style>
