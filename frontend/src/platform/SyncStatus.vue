<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { SyncSnapshot, TerminalHost } from "./terminalHost";

const props = defineProps<{ host: TerminalHost }>();
const status = ref<SyncSnapshot>();
const online = ref(navigator.onLine);
const dialog = ref<HTMLDialogElement>();
const failed = ref(false);
let unsubscribe: (() => void) | undefined;
let version = 0;
async function read() {
	if (!props.host.syncStatus) return;
	const ticket = ++version;
	try {
		const current = await props.host.syncStatus();
		if (ticket !== version) return;
		status.value = current;
		failed.value = false;
	} catch {
		if (ticket === version) failed.value = true;
	}
}
function network() {
	online.value = navigator.onLine;
	void read();
}
function open() {
	void read();
	dialog.value?.showModal();
}
onMounted(() => {
	unsubscribe = props.host.onSyncChanged?.(read);
	window.addEventListener("online", network);
	window.addEventListener("offline", network);
	void read();
});
onUnmounted(() => {
	version++;
	unsubscribe?.();
	window.removeEventListener("online", network);
	window.removeEventListener("offline", network);
});
const label = computed(() => {
	if (failed.value) return "Status unavailable";
	if (!online.value) return "Offline";
	if (!status.value) return "Checking";
	return {
		live: "Live",
		connecting: "Connecting",
		disabled: "Not connected",
		expired: "Sign in",
		fallback: "Scheduled",
	}[status.value.realtime];
});
const pending = computed(() => (failed.value ? null : status.value?.pending));
const warning = computed(() => failed.value || !!status.value?.errors.length || !online.value);
const last = computed(() => Math.max(status.value?.lastCatalog || 0, status.value?.lastInvoice || 0));
function stamp(time?: number | null, short = false) {
	if (!time) return "—";
	const date = new Date(time);
	return short
		? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
		: date.toLocaleString();
}
const records = [
	["invoices", "Invoices & exchanges"],
	["reports", "Cashier reports"],
	["openings", "Shift openings"],
	["closings", "Shift closings"],
] as const;
</script>

<template>
	<div v-if="host.syncStatus" class="sync-widget">
		<button
			type="button"
			class="sync-trigger"
			:class="{ warning }"
			aria-label="Sync details"
			aria-haspopup="dialog"
			@click="open"
		>
			<span class="sync-light"></span>
			<span class="sync-caption">
				<span class="sync-title"
					>{{ status?.syncing ? "Syncing…" : label }} ·
					{{ pending?.total ?? "—" }} pending</span
				>
				<small
					>Last sync {{ stamp(last, true)
					}}<template v-if="status?.errors.length">
						· {{ status.errors.length }}
						{{ status.errors.length === 1 ? "alert" : "alerts" }}</template
					></small
				>
			</span>
			<span aria-hidden="true">›</span>
		</button>
		<Teleport to="body">
			<dialog
				ref="dialog"
				aria-label="Sync details"
				class="sync-details"
				@keydown.stop
				@click.self="dialog?.close()"
			>
				<section>
					<header>
						<h2>Sync details</h2>
						<button type="button" aria-label="Close sync details" @click="dialog?.close()">
							×
						</button>
					</header>
					<div class="sync-band" :class="{ warning }">
						<span class="sync-light"></span>
						<b>{{ label }}</b
						><span>{{
							status?.syncing ? "Syncing…" : online ? "Network online" : "Saving locally"
						}}</span>
					</div>
					<p v-if="failed" role="alert">
						Could not read the current status. Reopen this panel to retry.
					</p>
					<template v-else-if="status">
						<dl>
							<div>
								<dt>Last catalog sync</dt>
								<dd>{{ stamp(status.lastCatalog) }}</dd>
							</div>
							<div>
								<dt>Last invoice upload this run</dt>
								<dd>{{ stamp(status.lastInvoice) }}</dd>
							</div>
						</dl>
						<p v-if="status.catalogPending && !status.deferred">Catalog update pending</p>
						<p v-if="status.deferred">
							Catalog refresh deferred. Finish carts and pending work first.
						</p>
						<h3>
							Pending on this register <b>{{ pending?.total ?? "—" }}</b>
						</h3>
						<dl v-if="pending">
							<div v-for="[key, title] of records" :key="key">
								<dt>{{ title }}</dt>
								<dd>{{ pending[key] }}</dd>
							</div>
						</dl>
						<h3>Sync errors</h3>
						<p v-if="!status.errors.length">No current sync errors.</p>
						<div class="sync-error" v-for="error in status.errors" :key="error.source">
							<b>{{ error.source }} · {{ stamp(error.at) }}</b>
							<p>{{ error.message }}</p>
						</div>
					</template>
				</section>
			</dialog>
		</Teleport>
	</div>
</template>

<style scoped>
.sync-widget,
.sync-details {
	--accent: #087761;
	--tint: #e2f5ee;
	font:
		500 13px/1.4 system-ui,
		sans-serif;
}
.warning {
	--accent: #92510b;
	--tint: #fff1d9;
}
.sync-widget .sync-trigger,
.sync-band {
	display: flex;
	align-items: center;
	gap: 10px;
	background: var(--tint);
	color: var(--accent);
	padding: 6px 10px;
	border: 0;
	border-radius: 12px;
	white-space: nowrap;
}
.sync-widget .sync-trigger {
	cursor: pointer;
	text-align: left;
	min-height: 44px;
	width: auto;
}
.sync-caption {
	display: grid;
	gap: 1px;
}
.sync-widget .sync-caption .sync-title {
	font:
		650 12px/1.35 system-ui,
		sans-serif;
}
.sync-caption small {
	font-size: 11px;
	opacity: 0.95;
}
.sync-light {
	background: currentColor;
	width: 8px;
	height: 8px;
	border-radius: 50%;
	box-shadow: 0 0 0 4px #0001;
}
.sync-details {
	margin: auto;
	padding: 0;
	border: 0;
	color: #172d41;
	background: #fff;
	width: min(440px, 94vw);
	max-height: 90dvh;
	border-radius: 20px;
	box-shadow: 0 20px 70px #081d3940;
}
.sync-details::backdrop {
	background: #081b3180;
}
section {
	padding: 22px;
}
header,
h3,
dl div {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
}
h2 {
	font-size: 20px;
	font-weight: 700;
}
header button {
	width: 36px;
	height: 36px;
	background: #eff4f8;
	color: #17364d;
	border-radius: 50%;
	border: 0;
	font-size: 23px;
	cursor: pointer;
}
.sync-band {
	margin: 16px 0 8px;
}
.sync-band span:last-child {
	margin-left: auto;
	font-size: 12px;
}
dl div {
	padding: 9px 0;
	border-bottom: 1px solid #e8eef2;
}
dt,
p {
	color: #4b6275;
}
dd {
	font-weight: 650;
	text-align: right;
	font-variant-numeric: tabular-nums;
}
h3 {
	font-size: 14px;
	margin: 18px 0 6px;
}
h3 b {
	background: #eaf0f6;
	border-radius: 8px;
	padding: 2px 9px;
}
.sync-error {
	background: #fff2e3;
	color: #864513;
	padding: 12px;
	border-radius: 10px;
	margin-top: 7px;
}
p {
	margin: 4px 0;
}
</style>
