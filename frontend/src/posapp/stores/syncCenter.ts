import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { useOfflineSyncStore } from "./offlineSyncStore";
import type { Verification } from "../services/verifyOfflineData";

type Activity = { status: string; done?: number; total?: number; percent?: number };

export const useSyncCenter = defineStore("syncCenter", () => {
	const sync = useOfflineSyncStore();
	const checks = ref<Verification[]>([]);
	const checking = ref(true);
	const error = ref("");
	const loading = ref<Record<string, Activity>>({});
	const pages = ref<Record<string, Activity>>({});
	const queueReady = ref<boolean | null>(null);
	const invoiceLoading = ref(false);
	const paymentInvoicesLoading = ref(false);
	const invoiceSyncs = ref(0);
	async function trackInvoiceSync<T>(run: () => Promise<T>) {
		invoiceSyncs.value++;
		try {
			return await run();
		} finally {
			invoiceSyncs.value--;
		}
	}
	const startup = ref(false);
	const retrying = ref("");
	const rows = computed(() => checks.value.map((check) => {
		const state = sync.resourceStates.find((entry) => entry.resourceId === check.id);
		const syncing = state?.status === "syncing";
		const activity = loading.value[check.id] || (syncing ? pages.value[check.id] : undefined);
		const busy = !!activity || syncing || retrying.value === check.id;
		const ready = check.ready && !busy && state?.status === "fresh" &&
			state.lastSyncedAt === check.lastSyncedAt;
		const status = busy ? activity?.status || "Syncing" : ready ? "Verified" :
			state?.status === "error" ? "Failed" : checking.value ? "Checking" : "Unverified";
		return { ...check, ready, busy, status, activity,
			error: busy || ready ? "" : state?.lastError || check.error };
	}));
	const verified = computed(() => rows.value.filter((row) => row.ready).length);
	const syncingInvoices = computed(() => invoiceSyncs.value > 0 ||
		sync.resourceStates.some((row) => row.resourceId === "invoice_outbox" && row.status === "syncing"));
	const ready = computed(() => queueReady.value === true && !checking.value && !startup.value && !error.value &&
		rows.value.length > 0 && verified.value === rows.value.length);
	const percent = computed(() => {
		if (ready.value) return 100;
		if (!rows.value.length) return 0;
		let completed = verified.value;
		for (const { activity } of rows.value) {
			if (!activity) continue;
			const fraction = activity.total ? (activity.done || 0) / activity.total : (activity.percent || 0) / 100;
			completed += Math.max(0, Math.min(0.99, fraction));
		}
		return Math.min(99, Math.floor(completed * 100 / rows.value.length));
	});
	const activities = computed(() => {
		const labels = rows.value.filter((row) => row.busy && row.id !== "customers").map((row) => row.label);
		if (loading.value.customers || rows.value.some((row) => row.id === "customers" && row.busy)) {
			labels.push(loading.value.customers?.status === "Loading" ? "Loading customers" : "Syncing customers");
		}
		if (!rows.value.length) {
			if (loading.value.items) labels.push("Items");
		}
		if (invoiceLoading.value || paymentInvoicesLoading.value) labels.push("Loading invoices");
		if (syncingInvoices.value) labels.push("Syncing invoices");
		return labels;
	});
	return { checks, checking, error, loading, pages, startup, queueReady, invoiceLoading, paymentInvoicesLoading, invoiceSyncs,
		trackInvoiceSync, retrying, rows, verified, percent, ready, activities, syncingInvoices };
});
