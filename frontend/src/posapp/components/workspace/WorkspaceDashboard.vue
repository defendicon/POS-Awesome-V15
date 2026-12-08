<template>
	<section class="workspace-dashboard" aria-labelledby="workspace-dashboard-title">
		<header class="dashboard-heading">
			<div>
				<h1 id="workspace-dashboard-title">{{ translate("Awesome Dashboard") }}</h1>
				<p v-if="data?.enabled">{{ data.company }} · {{ data.profile }} · {{ data.today }}</p>
			</div>
			<div class="dashboard-actions">
				<v-btn v-if="isSupervisor" variant="text" :loading="loading" @click="refresh += 1">
					{{ translate("Refresh") }}
				</v-btn>
				<v-btn v-if="isSupervisor" :to="workspaceModules.reports.to" variant="tonal" color="info">
					{{ translate("Reports") }}
				</v-btn>
			</div>
		</header>
		<v-alert v-if="!isSupervisor" type="warning" variant="tonal">
			{{ translate("A POS supervisor or manager is required for dashboard access.") }}
		</v-alert>
		<v-progress-linear v-else-if="loading" indeterminate :aria-label="translate('Loading dashboard')" />
		<v-alert v-else-if="failed" type="error" variant="tonal">
			{{ translate("Unable to load the dashboard for this POS Profile.") }}
		</v-alert>
		<v-alert v-else-if="data && !data.enabled" type="info" variant="tonal">
			{{ translate("The dashboard is disabled for this POS Profile.") }}
		</v-alert>
		<template v-else-if="data?.enabled">
			<div class="dashboard-sections">
				<section class="dashboard-section">
					<h2>{{ translate("Sales today") }}</h2>
					<p class="dashboard-value">
						{{ data.sales ? formatAmount(data.sales.net_sales ?? 0, data.currency) : translate("Unavailable") }}
					</p>
					<div class="dashboard-actions">
						<v-btn
							v-for="link in data.sales_links"
							:key="link.doctype"
							:href="deskListUrl(link)"
							variant="text"
							size="small"
							color="info"
						>
							{{ translate(link.doctype) }}
						</v-btn>
					</div>
				</section>
				<section v-if="data.drafts.length" class="dashboard-section">
					<h2>{{ translate("Draft invoices") }}</h2>
					<v-list density="compact" bg-color="transparent">
						<v-list-item
							v-for="metric in data.drafts"
							:key="metric.doctype"
							:href="deskListUrl(metric)"
						>
							{{ translate(metric.label) }}
							<template #append>{{ metric.count }}</template>
						</v-list-item>
					</v-list>
				</section>
				<section class="dashboard-section">
					<h2>{{ translate("Device sync") }}</h2>
					<p class="dashboard-value">{{ pendingInvoicesCount }}</p>
					<v-btn
						variant="text"
						size="small"
						color="info"
						@click="bus.emit('open_offline_invoices')"
					>
						{{ translate("Review offline invoices") }}
					</v-btn>
				</section>
			</div>
			<section v-if="data.company_metrics.length" class="dashboard-section company-section">
				<h2>{{ translate("Company activity") }}</h2>
				<v-list density="compact" bg-color="transparent">
					<v-list-item
						v-for="metric in data.company_metrics"
						:key="metric.label"
						:href="deskListUrl(metric)"
					>
						{{ metric.label }}
						<template #append>
							{{
								metric.amount === undefined
									? metric.count
									: formatAmount(metric.amount, data.currency)
							}}
						</template>
					</v-list-item>
				</v-list>
			</section>
			<section v-if="data.low_stock !== null" class="dashboard-section company-section">
				<h2>{{ translate("Low stock") }}</h2>
				<p>{{ translate("Threshold in stock units: {0}", [data.low_stock_threshold]) }}</p>
				<v-table density="compact">
					<thead>
						<tr>
							<th>{{ translate("Item") }}</th>
							<th>{{ translate("Warehouse") }}</th>
							<th>{{ translate("On hand") }}</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="item in data.low_stock" :key="item.item_code">
							<td>
								<a :href="`/app/item/${encodeURIComponent(item.item_code)}`">{{
									item.item_name
								}}</a>
							</td>
							<td>{{ item.warehouse }}</td>
							<td>{{ item.actual_qty }} {{ item.stock_uom }}</td>
						</tr>
						<tr v-if="!data.low_stock.length">
							<td colspan="3">{{ translate("No low-stock items to display.") }}</td>
						</tr>
					</tbody>
				</v-table>
			</section>
		</template>
	</section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { bus } from "../../bus";
import { workspaceModules } from "../../config/workspaceModules";
import {
	fetchWorkspaceDashboard,
	type WorkspaceDashboardResponse,
} from "../../services/dashboardService";
import { deskListUrl } from "../../utils/deskListUrl";
import { useEmployeeStore } from "../../stores/employeeStore";
import { useSyncStore } from "../../stores/syncStore";
import { useUIStore } from "../../stores/uiStore";
import { translate } from "../../utils/translate";

const ui = useUIStore();
const employee = useEmployeeStore();
const { pendingInvoicesCount } = storeToRefs(useSyncStore());
const posProfile = computed(() => ui.posProfile?.name);
const cashier = computed(() => employee.currentCashier?.user);
const isSupervisor = computed(() => Boolean(employee.currentCashier?.is_supervisor && !employee.isLocked));
const refresh = ref(0);
const loading = ref(false);
const failed = ref(false);
const data = ref<WorkspaceDashboardResponse | null>(null);

watch(
	[posProfile, cashier, isSupervisor, refresh],
	async ([profile, , allowed], __, cleanup) => {
		const controller = new AbortController();
		cleanup(() => controller.abort());
		data.value = null;
		loading.value = allowed;
		failed.value = false;
		if (!allowed) return;
		try {
			const response = await fetchWorkspaceDashboard(profile, controller.signal);
			if (!controller.signal.aborted) data.value = response;
		} catch (error) {
			if (controller.signal.aborted) return;
			console.error("Unable to load workspace dashboard", error);
			failed.value = true;
		} finally {
			if (!controller.signal.aborted) loading.value = false;
		}
	},
	{ immediate: true },
);

function formatAmount(amount: number, currency: string) {
	return `${amount.toLocaleString(undefined, { maximumFractionDigits: 6 })} ${currency}`;
}
</script>

<style scoped>
.workspace-dashboard {
	padding: 14px;
}
.dashboard-heading,
.dashboard-actions {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 8px;
}
.dashboard-heading {
	justify-content: space-between;
	margin-block-end: 14px;
}
.dashboard-heading h1 {
	font-size: 1.35rem;
}
.dashboard-sections {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
	gap: 10px;
}
.dashboard-section {
	min-width: 0;
	padding: 10px;
	border: 1px solid var(--pos-border);
	border-radius: 7px;
	background: var(--pos-card-bg);
}
.dashboard-section h2 {
	font-size: 1rem;
}
.dashboard-value {
	font-size: 1.25rem;
	font-weight: 600;
	margin-block: 4px;
}
.company-section {
	margin-block-start: 10px;
}
</style>
