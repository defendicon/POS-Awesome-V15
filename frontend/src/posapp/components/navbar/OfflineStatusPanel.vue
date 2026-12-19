<template>
	<transition name="offline-status-panel-fade">
		<v-card
			v-if="props.modelValue"
			data-test="offline-status-panel"
			class="offline-status-panel pos-themed-card"
			elevation="16"
		>
			<div class="offline-status-panel__header">
				<div class="offline-status-panel__copy">
					<div class="offline-status-panel__title">
						{{ __("Loading & Sync") }}
					</div>
					<div class="offline-status-panel__subtitle">
						{{ center.ready ? __("Ready for offline sales") : __("Preparing offline data") }}
					</div>
				</div>
				<v-chip size="small" variant="tonal" :color="chipColor" class="offline-status-panel__chip">
					{{ connectivityLabel }}
				</v-chip>
			</div>

			<section class="sync-overview" :class="{ verified: center.ready }" aria-live="polite">
				<div class="sync-line">
					<strong>{{ center.percent }}%</strong>
					<span>{{ center.verified }} / {{ center.rows.length }} {{ __("verified") }}</span>
					<button type="button" :aria-label="__('Close')" @click="offlineSyncStore.setPanelOpen(false)">×</button>
				</div>
				<progress :value="center.percent" max="100" :aria-label="__('Offline preparation')" />
				<div v-if="center.error" class="sync-error">{{ center.error }}</div>
				<div v-if="center.startup">{{ __("Starting register…") }}</div>
				<div v-if="!center.rows.length">{{ __("Checking saved data…") }}</div>
			</section>
			<section class="sync-list">
				<div v-for="row in center.rows" :key="row.id" class="sync-row"
					:data-test="'sync-row-' + row.id" :class="{ verified: row.ready, busy: row.busy }">
					<div class="sync-line">
						<strong>{{ __(row.label) }}</strong>
						<span class="sync-state">{{ __(row.status) }}</span>
						<button v-if="!row.busy && !center.checking" type="button"
							:disabled="!!center.retrying || !summary.networkOnline || !summary.serverOnline || summary.manualOffline"
							:title="__('Refresh') + ' · ' + __(row.label)" :aria-label="__('Refresh') + ' · ' + __(row.label)"
							@click="$emit('retry-resource', row.id)">
							<v-icon icon="mdi-refresh" size="16" />
						</button>
					</div>
					<template v-if="row.busy">
						<progress v-if="row.activity?.total" :max="row.activity.total" :value="row.activity.done || 0" />
						<progress v-else-if="row.activity?.percent" max="100" :value="row.activity.percent" />
						<progress v-else />
						<small v-if="row.activity?.done != null">
							{{ row.activity.done.toLocaleString() }}
							<template v-if="row.activity.total">
								/ {{ row.activity.total.toLocaleString() }} ·
								{{ Math.max(0, row.activity.total - row.activity.done).toLocaleString() }} {{ __("remaining") }}
							</template>
							<template v-else>{{ __("received") }}</template>
						</small>
					</template>
					<small v-else>
						<span v-if="row.count != null">{{ row.count.toLocaleString() }} {{ __("saved") }} · </span>
						{{ row.lastSyncedAt ? new Date(row.lastSyncedAt).toLocaleString() : __("Never synced") }}
					</small>
					<div v-if="row.error && !center.checking" class="sync-error">{{ __(row.error) }}</div>
				</div>
				<div class="sync-row">
					<div class="sync-line">
						<strong>{{ __("Invoices") }}</strong>
						<span>{{ summary.pendingInvoices }} {{ __("pending") }}</span>
					</div>
					<small v-if="center.queueReady === null">{{ __("Checking invoice storage…") }}</small>
					<small v-else-if="!center.queueReady" class="sync-error">{{ __("Offline invoice storage unavailable") }}</small>
					<small v-if="center.invoiceLoading || center.paymentInvoicesLoading">{{ __("Loading invoices…") }}</small>
					<small v-if="center.syncingInvoices">{{ __("Syncing invoices…") }}</small>
					<progress v-if="center.invoiceLoading || center.paymentInvoicesLoading || center.syncingInvoices" />
				</div>
			</section>
			<details>
			<summary>{{ __("Device details") }}</summary>
			<div class="offline-status-panel__meta">
				<div class="offline-status-panel__meta-item">
					<span class="offline-status-panel__meta-label">{{ __("Pending Sales") }}</span>
					<strong>{{ summary.pendingInvoices }}</strong>
				</div>
				<div class="offline-status-panel__meta-item">
					<span class="offline-status-panel__meta-label">{{ __("Cache Usage") }}</span>
					<strong>{{ cacheUsageLabel }}</strong>
				</div>
			</div>

			<div
				v-if="bootstrapWarning.active"
				class="offline-status-panel__warning"
				data-test="offline-status-warning"
			>
				<div class="offline-status-panel__warning-title">
					{{ bootstrapWarning.title }}
				</div>
				<div
					v-for="message in bootstrapWarning.messages"
					:key="message"
					class="offline-status-panel__warning-line"
				>
					{{ message }}
				</div>
			</div>

			<div class="offline-status-panel__section">
				<div class="offline-status-panel__section-title">{{ __("Device readiness") }}</div>
				<div v-if="readinessError" class="offline-status-panel__warning">{{ readinessError }}</div>
				<div
					v-for="row in readiness?.rows || []"
					:key="row.id"
					class="offline-status-panel__resource"
					:data-test="`offline-readiness-${row.id}`"
				>
					<strong>{{ row.label }} — {{ row.status }}</strong>
					<div v-if="row.status !== 'ready'">{{ row.message }}</div>
					<div>
						{{
							row.lastSyncedAt
								? new Date(row.lastSyncedAt).toLocaleString()
								: __("Never verified")
						}}
					</div>
				</div>
				<div>
					{{
						__(
							"Stock is a snapshot for this device. Sales on other disconnected terminals are not included.",
						)
					}}
				</div>
				<div v-if="readiness">
					{{ __("Stale cache policy") }}: {{ readiness.policy }} · {{ readiness.maxHours }}
					{{ __("hours") }}
				</div>
				<div>{{ __("Cashiers prepared") }}: {{ preparedCashiers.length }}</div>
				<div v-if="accessExpires">
					{{ __("Earliest cashier access expiry") }}: {{ new Date(accessExpires).toLocaleString() }}
				</div>
			</div>

			<div class="offline-status-panel__section">
				<div class="offline-status-panel__section-title">
					{{ __("Offline Capabilities") }}
				</div>
				<div v-if="capabilitySummaries.length" class="offline-status-panel__resources">
					<div
						v-for="capability in capabilitySummaries"
						:key="capability.id"
						class="offline-status-panel__resource"
						:data-test="`offline-capability-${capability.id}`"
					>
						<div class="offline-status-panel__resource-head">
							<div class="offline-status-panel__resource-title">
								{{ capability.label }}
							</div>
							<div class="offline-status-panel__resource-status">
								{{ capability.status }}
							</div>
						</div>
						<div class="offline-status-panel__resource-detail">
							{{ capability.message }}
						</div>
						<div v-if="capability.action" class="offline-status-panel__resource-id">
							{{ capability.action }}
						</div>
					</div>
				</div>
				<div v-else class="offline-status-panel__empty">
					{{ __("No capability warnings recorded yet.") }}
				</div>
			</div>

			<div class="offline-status-panel__section">
				<div class="offline-status-panel__section-title">
					{{ __("Resource Health") }}
				</div>
				<div v-if="sortedResources.length" class="offline-status-panel__resources">
					<div
						v-for="resource in sortedResources"
						:key="resource.resourceId"
						class="offline-status-panel__resource"
						:data-test="`offline-status-resource-${resource.resourceId}`"
					>
						<div class="offline-status-panel__resource-head">
							<div class="offline-status-panel__resource-title">
								{{ resource.label }}
							</div>
							<div class="offline-status-panel__resource-status">
								{{ resource.status }}
							</div>
						</div>
						<div class="offline-status-panel__resource-id">
							{{ resource.resourceId }}
						</div>
						<div v-if="resource.lastError" class="offline-status-panel__resource-detail">
							{{ resource.lastError }}
						</div>
					</div>
				</div>
				<div v-else class="offline-status-panel__empty">
					{{ __("No offline sync issues recorded yet.") }}
				</div>
			</div>

			</details>

			<div class="offline-status-panel__actions">
				<button
					type="button"
					data-test="offline-status-action-connectivity"
					@click="$emit('toggle-offline')"
				>
					{{ connectivityActionLabel }}
				</button>
				<button
					type="button"
					data-test="offline-status-action-refresh"
					@click="$emit('refresh-offline-data')"
				>
					{{ __("Refresh Offline Data") }}
				</button>
				<button
					type="button"
					v-if="canMaintain"
					data-test="offline-status-action-rebuild"
					@click="$emit('rebuild-offline-data')"
				>
					{{ __("Rebuild Offline Data") }}
				</button>
				<button
					type="button"
					v-if="canMaintain"
					data-test="offline-status-action-clear-cache"
					@click="$emit('clear-cache')"
				>
					{{ __("Clear Cache") }}
				</button>
				<button
					type="button"
					data-test="offline-status-action-diagnostics"
					@click="$emit('open-diagnostics')"
				>
					{{ __("View Data Diagnostics") }}
				</button>
			</div>
		</v-card>
	</transition>
</template>

<script setup lang="ts">
import { computed, ref, watch, onUnmounted } from "vue";
import { storeToRefs } from "pinia";

import { useOfflineSyncStore } from "../../stores/offlineSyncStore";
import { useSyncCenter } from "../../stores/syncCenter";
import { useUIStore } from "../../stores/uiStore";
import { readOfflineReadiness } from "../../services/offlineReadiness";
import { loadOfflineCashiers } from "../../utils/offlineCashier";

defineOptions({
	name: "OfflineStatusPanel",
});

const props = defineProps<{
	modelValue: boolean;
	canMaintain?: boolean;
}>();

defineEmits<{
	(e: "update:modelValue", value: boolean): void;
	(e: "toggle-offline"): void;
	(e: "refresh-offline-data"): void;
	(e: "retry-resource", id: string): void;
	(e: "rebuild-offline-data"): void;
	(e: "clear-cache"): void;
	(e: "open-diagnostics"): void;
}>();

// @ts-ignore
const __ = (window as any).__ || ((text: string) => text);

const offlineSyncStore = useOfflineSyncStore();
const uiStore = useUIStore();
const center = useSyncCenter();
const readiness = ref<Awaited<ReturnType<typeof readOfflineReadiness>> | null>(null);
const readinessError = ref("");
const preparedCashiers = ref<ReturnType<typeof loadOfflineCashiers>>([]);
const accessExpires = computed(() =>
	preparedCashiers.value.length
		? Math.min(...preparedCashiers.value.map((row) => Number(row.offline_access?.expires_at || 0) * 1000))
		: 0,
);
let readinessVersion = 0;
async function refreshReadiness() {
	const version = ++readinessVersion;
	if (!props.modelValue || !uiStore.posProfile?.name) return;
	try {
		const result = await readOfflineReadiness(uiStore.posProfile);
		if (version !== readinessVersion) return;
		readiness.value = result;
		preparedCashiers.value = loadOfflineCashiers(uiStore.posProfile.name);
		readinessError.value = "";
	} catch (error: any) {
		readinessError.value = error?.message || "Unable to verify device cache.";
	}
}
watch(() => [props.modelValue, uiStore.posProfile, offlineSyncStore.resourceStates], refreshReadiness, {
	immediate: true,
	deep: true,
});
const readinessTimer = setInterval(refreshReadiness, 15_000);
onUnmounted(() => {
	readinessVersion++;
	clearInterval(readinessTimer);
});
const {
	summary,
	bootstrapWarning,
	capabilitySummaries,
	connectivityLabel,
	connectivityTone,
	sortedResources,
} = storeToRefs(offlineSyncStore);

const connectivityActionLabel = computed(() =>
	summary.value.manualOffline ? __("Go Online") : __("Go Offline"),
);

const chipColor = computed(() => {
	switch (connectivityTone.value) {
		case "success":
			return "success";
		case "danger":
			return "error";
		default:
			return "warning";
	}
});

const cacheUsageLabel = computed(() => `${summary.value.cacheUsage || 0}%`);
</script>

<style scoped>
.offline-status-panel {
	position: fixed;
	top: 66px;
	inset-inline-end: 12px;
	width: min(430px, calc(100vw - 24px));
	max-height: calc(100vh - 100px);
	overflow-y: auto;
	padding: 16px;
	display: grid;
	gap: 14px;
	z-index: 12;
	border: 1px solid var(--pos-border);
	box-shadow: 0 18px 40px var(--pos-shadow-dark);
}

.offline-status-panel__header,
.offline-status-panel__meta,
.offline-status-panel__resource-head,
.offline-status-panel__actions {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: 10px;
}

.offline-status-panel__copy,
.offline-status-panel__section,
.offline-status-panel__resources {
	display: grid;
	gap: 6px;
}

.offline-status-panel__title {
	font-size: 14px;
	font-weight: 700;
	color: var(--pos-text-primary);
}

.offline-status-panel__subtitle,
.offline-status-panel__meta-label,
.offline-status-panel__resource-detail,
.offline-status-panel__empty,
.offline-status-panel__resource-id,
.offline-status-panel__warning-line {
	font-size: 12px;
	line-height: 1.4;
	color: var(--pos-text-secondary);
}

.offline-status-panel__meta {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
}

.offline-status-panel__meta-item {
	display: grid;
	gap: 4px;
}

.offline-status-panel__warning {
	padding: 12px;
	border-radius: 14px;
	background: rgba(255, 152, 0, 0.09);
	border: 1px solid rgba(255, 152, 0, 0.28);
	display: grid;
	gap: 6px;
}

.offline-status-panel__warning-title,
.offline-status-panel__section-title,
.offline-status-panel__resource-title,
.offline-status-panel__resource-status {
	font-size: 12px;
	font-weight: 700;
	color: var(--pos-text-primary);
}

.offline-status-panel__resources {
	max-height: 220px;
	overflow-y: auto;
	padding-right: 4px;
}

.offline-status-panel__resource {
	padding: 10px 12px;
	border-radius: 12px;
	border: 1px solid var(--pos-border);
	background: var(--pos-card-bg);
	display: grid;
	gap: 4px;
}

.offline-status-panel__resource-status {
	text-transform: capitalize;
	color: #ff9800;
}

.offline-status-panel__actions {
	flex-wrap: wrap;
	justify-content: flex-start;
}

.offline-status-panel__actions button {
	border: 1px solid var(--pos-border);
	background: var(--pos-hover-bg);
	color: var(--pos-text-primary);
	border-radius: 999px;
	padding: 8px 12px;
	font-size: 12px;
	font-weight: 600;
	transition:
		background 0.18s ease,
		border-color 0.18s ease,
		transform 0.18s ease;
}

.offline-status-panel__actions button:hover {
	background: var(--pos-focus-bg);
	border-color: var(--pos-primary);
	transform: translateY(-1px);
}

.offline-status-panel-fade-enter-active,
.offline-status-panel-fade-leave-active {
	transition:
		opacity 0.18s ease,
		transform 0.18s ease;
}

.offline-status-panel-fade-enter-from,
.offline-status-panel-fade-leave-to {
	opacity: 0;
	transform: translateY(-6px);
}

@media (max-width: 768px) {
	.offline-status-panel {
		inset-inline-end: 10px;
		width: min(340px, calc(100vw - 20px));
	}
}
.sync-overview, .sync-row { display: grid; gap: 5px; font-size: 13px; }
.sync-overview strong { font-size: 22px; color: var(--pos-primary); }
.sync-line { display: flex; align-items: center; gap: 8px; }
.sync-line strong { margin-inline-end: auto; }
.sync-line button { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 6px; font-size: 20px; }
.sync-line button:hover { background: var(--pos-hover-bg); }
.sync-line button:disabled { opacity: .4; }
.sync-row { padding: 8px 0; border-bottom: 1px solid var(--pos-border); }
.sync-row small, details { font-size: 12px; color: var(--pos-text-secondary); }
.sync-state { color: var(--pos-warning); font-size: 12px; font-weight: 600; }
.verified .sync-state, .sync-overview.verified strong { color: var(--pos-success); }
.sync-error { color: var(--pos-error); overflow-wrap: anywhere; font-size: 12px; }
.busy .sync-state { color: var(--pos-primary); }
progress { width: 100%; height: 7px; accent-color: var(--pos-primary); }
.verified progress { accent-color: var(--pos-success); }
summary { cursor: pointer; font-weight: 600; padding: 6px 0; }
</style>
