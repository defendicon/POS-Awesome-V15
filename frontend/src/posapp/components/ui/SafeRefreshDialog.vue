<template>
	<v-dialog v-model="visible" persistent max-width="480">
		<v-card class="pos-themed-card">
			<v-card-title>{{ __("Safe Refresh") }}</v-card-title>
			<v-card-text>
				<v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
				<v-alert v-if="navigationNotice" type="info" variant="tonal" role="status">{{
					navigationNotice
				}}</v-alert>
				<p v-if="paused">
					{{
						__(
							"Web till paused for Windows. Keep this opening open. Resume only after Windows releases it.",
						)
					}}
				</p>
				<details v-if="paused && owner">
					<summary>{{ __("Windows PC lost or uninstalled?") }}</summary>
					<p>
						{{
							__(
								"Retire the old installation first. It can still record sales offline. Unsynced work cannot be downloaded from ERPNext. Preserve the original data for reconciliation.",
							)
						}}
					</p>
					<v-text-field
						v-model="opening"
						:label="__('Type the opening to confirm') + ' ' + owner.opening"
					/>
					<v-text-field v-model="reason" maxlength="250" :label="__('Reason for recovery')" />
					<v-checkbox
						v-model="retired"
						:label="
							__(
								'I stopped the old till and understand unsynced invoices need reconciliation.',
							)
						"
					/>
					<v-btn
						color="error"
						:disabled="
							running || !retired || opening !== owner.opening || reason.trim().length < 8
						"
						@click="recover"
						>{{ __("Retire Windows and enable web") }}</v-btn
					>
				</details>
				<div v-if="summary && !paused">
					<p>
						{{
							summary.hasCart
								? __("Your current cart has been saved for recovery.")
								: __("No active cart needs saving.")
						}}
					</p>
					<p>{{ __("Pending invoices") }}: {{ summary.pendingInvoices }}</p>
					<p>{{ __("Other pending transactions") }}: {{ summary.pendingOtherWrites }}</p>
					<p>{{ __("Saved carts on this device") }}: {{ summary.savedCarts }}</p>
					<p>{{ __("Submission recovery records") }}: {{ summary.submissionIntents }}</p>
					<p v-if="summary.savedCarts || summary.submissionIntents">
						{{
							__(
								"These recovery records can block cache clearing even when pending invoices are 0. Review saved carts and invoice recovery before clearing cache.",
							)
						}}
					</p>
					<p>
						{{
							__(
								"Pending transactions will stay on this device. Refresh does not clear cache or submit invoices.",
							)
						}}
					</p>
				</div>
				<details
					v-if="
						!paused && !independent &&
						summary &&
						!request.action &&
						!request.update &&
						!summary.hasCart &&
						!summary.pendingInvoices &&
						!summary.pendingOtherWrites &&
						!summary.savedCarts &&
						!summary.submissionIntents
					"
				>
					<summary>{{ __("Transfer to older Windows versions only") }}</summary>
					<p>
						{{
							__(
								"Close other POS windows. This pauses this web till until Windows releases the opening.",
							)
						}}
					</p>
					<v-btn :disabled="running || checking" @click="handover">{{
						__("Pause and hand over")
					}}</v-btn>
				</details>
			</v-card-text>
			<v-card-actions v-if="paused">
				<v-btn :disabled="running" @click="handover">{{
					__("Check and resume web till")
				}}</v-btn>
			</v-card-actions>
			<v-card-actions v-else>
				<v-btn :disabled="running" @click="cancel">{{ __("Cancel") }}</v-btn>
				<v-btn
					:loading="checking || running"
					:disabled="checking || running"
					@click="confirmRefresh"
					>{{
						error
							? __("Retry checks")
							: navigationNotice
								? __("Retry refresh")
								: __("Refresh safely")
					}}</v-btn
				>
			</v-card-actions>
		</v-card>
	</v-dialog>
</template>
<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { getActivePinia } from "pinia";
import { useUIStore } from "../../stores/uiStore";
import { useUpdateStore } from "../../stores/updateStore";
import {
	SAFE_REFRESH_REQUEST,
	requestSafeRefresh,
	prepareSafeRefresh,
	type RefreshRequest,
} from "../../services/safeRefresh";
import {
	observeTill,
	stopped,
	freezeTill,
	resumeTill,
	detectWindowsOwner,
	recoverTill,
} from "../../services/terminalHandover";
const independent = ref(false);
const owner = ref<{ opening: string; marker: string }>(),
	opening = ref(""),
	reason = ref(""),
	retired = ref(false);
async function checkOwner() {
	if (running.value || checking.value || leaving) return;
	try {
		const next = await detectWindowsOwner();
		if (owner.value?.marker !== next?.marker) {
			retired.value = false;
			opening.value = reason.value = "";
		}
		independent.value = !!next?.independent;
		owner.value = independent.value ? undefined : next;
		if (independent.value && paused.value && !stopped()) {
			paused.value = false;
			visible.value = false;
			navigationNotice.value = "";
		}
		inspectPause();
	} catch (e) {
		console.warn("Could not refresh terminal ownership", e);
	}
}
async function recover() {
	if (!owner.value || !retired.value || running.value) return;
	running.value = true;
	try {
		await recoverTill(opening.value, owner.value.marker, reason.value);
	} catch (e) {
		error.value = String(e);
	} finally {
		running.value = false;
	}
}
const paused = ref(false);
let untrack: (() => void) | undefined;
function inspectPause() {
	try {
		if (stopped()) {
			paused.value = true;
			visible.value = true;
		}
	} catch {
		error.value = "Browser storage unavailable. Windows transfer disabled.";
	}
}
async function handover() {
	if (running.value || checking.value) return;
	running.value = true;
	error.value = "";
	try {
		if (paused.value) await resumeTill();
		else navigationNotice.value = "Ready for Windows: " + (await freezeTill(busy));
	} catch (e) {
		error.value = String(e);
	} finally {
		inspectPause();
		running.value = false;
	}
}
const __ = window.__ || ((text: string) => text);
const ui = useUIStore(),
	update = useUpdateStore();
const visible = ref(false),
	checking = ref(false),
	running = ref(false),
	error = ref(""),
	navigationNotice = ref("");
const summary = ref<Awaited<ReturnType<typeof prepareSafeRefresh>> | null>(null);
let request: RefreshRequest = {};
let generation = 0;
let leaving = false;
let actionPending = false;
let navigationTimer: ReturnType<typeof setTimeout> | undefined;
function allowRetryIfNavigationStops(message: string) {
	if (leaving) return;
	clearTimeout(navigationTimer);
	navigationTimer = setTimeout(() => {
		if (!visible.value || !running.value) return;
		running.value = false;
		navigationNotice.value = message;
	}, 5000);
}
function onPageHide() {
	leaving = true;
	clearTimeout(navigationTimer);
}
// Do not instantiate the invoice store before Frappe/offline bootstrap is ready.
const busy = () =>
	Boolean(ui.isFrozen || ui.isLoading || getActivePinia()?.state.value.invoice?.exchangeSession);
function cancel() {
	generation++;
	clearTimeout(navigationTimer);
	visible.value = false;
	request.onCancel?.();
}
async function check() {
	const run = generation;
	checking.value = true;
	error.value = "";
	navigationNotice.value = "";
	summary.value = null;
	try {
		const result = await prepareSafeRefresh(busy);
		if (run === generation) summary.value = result;
	} catch (reason: any) {
		if (run === generation) error.value = reason?.message || String(reason);
	} finally {
		if (run === generation) checking.value = false;
	}
}
async function confirmRefresh() {
	if (checking.value || running.value) return;
	const run = generation;
	const retry = Boolean(error.value);
	await check(); // Recheck at action time; work may have changed while reviewing.
	if (!summary.value || retry || run !== generation || !visible.value) return;
	running.value = true;
	actionPending = true;
	try {
		await (request.action || (() => window.location.reload()))();
		actionPending = false;
		if (!request.update || !update.reloading)
			allowRetryIfNavigationStops(
				__(
					"Reload is taking longer than usual. If this page stays open, retry the refresh or cancel.",
				),
			);
	} catch (reason: any) {
		actionPending = false;
		clearTimeout(navigationTimer);
		error.value = reason?.message || String(reason);
		running.value = false;
		if (request.update) update.reloading = false;
	}
}
function open(event: Event) {
	event.preventDefault();
	if (visible.value) return;
	request = (event as CustomEvent<RefreshRequest>).detail || {};
	generation++;
	leaving = false;
	visible.value = true;
	void check();
}
function shortcut(event: KeyboardEvent) {
	// Browser chrome/address-bar shortcuts remain browser controlled.
	if (
		event.defaultPrevented ||
		event.repeat ||
		!(event.ctrlKey || event.metaKey) ||
		event.altKey ||
		event.key.toLowerCase() !== "r"
	)
		return;
	event.preventDefault();
	event.stopImmediatePropagation();
	if (!running.value) requestSafeRefresh();
}
watch(
	() => update.reloading,
	(value) => {
		if (!value && running.value && request.update && !actionPending) {
			allowRetryIfNavigationStops(
				__(
					"Reload is taking longer than usual. If this page stays open, retry the refresh or cancel.",
				),
			);
		}
	},
);
onMounted(() => {
	untrack = observeTill(inspectPause);
	void checkOwner();
	window.addEventListener("focus", checkOwner);
	window.addEventListener("online", checkOwner);
	inspectPause();
	window.addEventListener(SAFE_REFRESH_REQUEST, open);
	window.addEventListener("pagehide", onPageHide);
	window.addEventListener("keydown", shortcut, true);
});
onUnmounted(() => {
	untrack?.();
	window.removeEventListener("focus", checkOwner);
	window.removeEventListener("online", checkOwner);
	generation++;
	clearTimeout(navigationTimer);
	window.removeEventListener(SAFE_REFRESH_REQUEST, open);
	window.removeEventListener("pagehide", onPageHide);
	window.removeEventListener("keydown", shortcut, true);
});
</script>
