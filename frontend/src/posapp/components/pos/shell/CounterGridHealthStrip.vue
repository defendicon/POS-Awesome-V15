<template>
	<footer
		class="counter-grid-health"
		:class="{ 'counter-grid-health--checkout': layout }"
		:aria-label="__('Counter operational status')"
	>
		<div class="counter-grid-health__context" :title="warehouse || undefined">
			<v-icon icon="mdi-warehouse" size="15" />
			<span>{{ warehouse || __("Warehouse not selected") }}</span>
		</div>
		<div
			class="counter-grid-health__context counter-grid-health__context--price"
			:title="priceList || undefined"
		>
			<v-icon icon="mdi-tag-outline" size="15" />
			<span>{{ priceList || __("Price list not selected") }}</span>
		</div>
		<button type="button" class="sync-entry" data-testid="counter-grid-health-sync"
			:class="{ verified: center.ready, failed: !!center.error }"
			:aria-expanded="sync.panelOpen" @click="sync.setPanelOpen(!sync.panelOpen)">
			<v-icon :icon="center.ready ? 'mdi-check-circle-outline' : 'mdi-sync'" size="16" />
			<strong>{{ label }}</strong>
			<progress :value="center.percent" max="100" :aria-label="__('Offline preparation')" />
			<b>{{ center.percent }}%</b>
			<span v-if="center.activities.length">{{ center.activities.map((activity) => __(activity)).join(" · ") }}</span>
			<span v-if="sync.summary.pendingInvoices">{{ sync.summary.pendingInvoices }} {{ __("pending sales") }}</span>
			<v-icon icon="mdi-chevron-up" size="15" />
		</button>
		<span class="counter-grid-health__template">{{
			layout === "retail" ? __("Retail") : layout === "classic" ? __("Classic") : __("Counter Grid")
		}}</span>
	</footer>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useSyncCenter } from "../../../stores/syncCenter";
import { useOfflineSyncStore } from "../../../stores/offlineSyncStore";

defineProps<{
	layout?: "classic" | "retail";
	warehouse?: string | null;
	priceList?: string | null;
}>();

const __ = window.__ || ((value: string) => value);
const sync = useOfflineSyncStore();
const center = useSyncCenter();
const label = computed(() => {
	if (center.ready) return __("Offline ready");
	if (center.activities.length) return __("Loading & Sync");
	if (center.checking || center.startup) return __("Preparing offline data");
	return __("Sync incomplete");
});
</script>

<style scoped>
.counter-grid-health {
	display: flex;
	align-items: center;
	gap: 6px;
	min-width: 0;
	height: 34px;
	padding: 3px 8px;
	border-top: 2px solid var(--counter-rugged-navy-raised);
	background: var(--counter-rugged-surface);
	color: var(--pos-text-secondary);
	font-size: 0.72rem;
}

.counter-grid-health__context {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	min-width: 0;
	height: 25px;
	padding: 0 7px;
	border: 1px solid var(--pos-border);
	border-radius: 3px;
	background: var(--pos-surface-muted);
	color: var(--pos-text-secondary);
	white-space: nowrap;
}

.counter-grid-health__context {
	flex: 1 1 120px;
	max-width: 190px;
}

.counter-grid-health__context span {
	overflow: hidden;
	text-overflow: ellipsis;
}

.counter-grid-health__template {
	margin-inline-start: auto;
	font-weight: 700;
	color: var(--counter-rugged-blue, var(--pos-primary));
	white-space: nowrap;
}

.counter-grid-health--checkout {
	flex: 0 0 34px;
	width: 100%;
	height: 34px;
	border-top: 1px solid var(--pos-border);
	background: var(--pos-card-bg);
	font-size: 0.8125rem;
	overflow-x: auto;
	scrollbar-width: thin;
}

.counter-grid-health--checkout .counter-grid-health__context {
	flex: 0 0 auto;
	border-radius: 6px;
}

.counter-grid-health--checkout .counter-grid-health__context {
	max-width: clamp(128px, 15vw, 220px);
}

@media (max-width: 1199px) {
	.counter-grid-health:not(.counter-grid-health--checkout) .counter-grid-health__context--price,
	.counter-grid-health:not(.counter-grid-health--checkout) .counter-grid-health__template {
		display: none;
	}

	.counter-grid-health__context {
		padding-inline: 5px;
	}
}
.sync-entry {
	display: inline-flex;
	align-items: center;
	gap: 8px;
	height: 26px;
	padding: 0 9px;
	flex: 0 0 auto;
	border-radius: 6px;
	color: var(--pos-primary);
	background: var(--pos-surface-muted);
	border: 1px solid var(--pos-border);
	font: inherit;
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
	cursor: pointer;
}
.sync-entry:hover, .sync-entry:focus-visible { border-color: currentColor; }
.sync-entry.verified { color: var(--pos-success); }
.sync-entry.failed { color: var(--pos-error); }
.sync-entry progress { width: 84px; height: 6px; accent-color: currentColor; }
@media (max-width: 760px) {
	.sync-entry { order: -1; gap: 4px; font-size: 12px; }
	.sync-entry progress { display: none; }
	.counter-grid-health { overflow-x: auto; }
}
</style>
