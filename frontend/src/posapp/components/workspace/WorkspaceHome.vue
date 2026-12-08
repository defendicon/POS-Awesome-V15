<template>
	<section :class="{ 'workspace-home': !recoveryOpen }" :aria-labelledby="recoveryOpen ? 'recovery-center-title' : 'workspace-home-title'">
		<h1 v-if="!recoveryOpen" id="workspace-home-title">{{ translate("Workspace Home") }}</h1>
		<v-btn v-if="recoveryCompanies.length" variant="text" color="primary" @click="recoveryOpen = !recoveryOpen">
			{{ translate(recoveryOpen ? "Back to Workspace Home" : "Recovery Center") }}
		</v-btn>
		<RecoveryCenter v-if="recoveryOpen" :companies="recoveryCompanies" :default-company="recoveryDefault" />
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
}

const RecoveryCenter = defineAsyncComponent(() => import("./RecoveryCenter.vue"));
const recoveryOpen = ref(false);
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
