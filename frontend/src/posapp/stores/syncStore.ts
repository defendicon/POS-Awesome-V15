/**
 * Lightweight Pinia store for the legacy offline invoice sync queue.
 *
 * This store wraps the offline invoice queue helpers (`syncOfflineInvoices`,
 * `getPendingInvoiceRecoveryCount`) and exposes a reactive `pendingInvoicesCount`
 * for status-bar badges. It does **not** drive the full `SyncCoordinator` —
 * the coordinator manages background resource sync independently.
 *
 * **`syncPendingInvoices()`**
 * Reports pending invoices in the shared sync panel and then
 * calls `syncOfflineInvoices()`. The sync is skipped entirely when `isOffline()`
 * returns true. On completion it shows success/draft toasts and refreshes the
 * count. Errors are caught and logged; the count is always updated in `finally`.
 *
 * **Options API style**
 * This store uses the Options API form of `defineStore` (with `state` /
 * `actions`) rather than the Setup API used by newer stores in this codebase.
 */
import { defineStore } from "pinia";
import {
	getInvoiceOutboxMode,
	getPendingInvoiceOutboxCount,
	getPendingInvoiceRecoveryCount,
	syncOfflineInvoices,
	isOffline,
} from "../../offline/index";
import { useSyncCoordinator } from "../../offline/sync/useSyncCoordinator";
import { useSyncCenter } from "./syncCenter";
import { useToastStore } from "./toastStore.js";

export const useSyncStore = defineStore("sync", {
	state: () => ({
		pendingInvoicesCount: 0,
	}),
	actions: {
		async updatePendingCount() {
			try {
				this.pendingInvoicesCount =
					await getPendingInvoiceRecoveryCount();
			} catch (error) {
				console.error("Failed to update pending invoices count", error);
			}
		},
		setPendingCount(count: number) {
			this.pendingInvoicesCount = count;
		},
		async syncPendingInvoices() {
			const toastStore = useToastStore();
			await this.updatePendingCount();

			if (isOffline()) {
				return;
			}

			try {
				const result = await useSyncCenter().trackInvoiceSync(async () =>
					getInvoiceOutboxMode() === "coordinator"
						? await useSyncCoordinator()
								.runTrigger("user_action")
								.then(async () => ({
									pending:
										await getPendingInvoiceOutboxCount(),
									synced: 0,
									drafted: 0,
								}))
						: await syncOfflineInvoices(),
				);
				if (result && (result.synced || result.drafted)) {
					if (result.synced) {
						toastStore.show({
							title: `${result.synced} offline invoice${result.synced > 1 ? "s" : ""} synced`,
							color: "success",
						});
					}
					if (result.drafted) {
						toastStore.show({
							title: `${result.drafted} offline invoice${result.drafted > 1 ? "s" : ""} saved as draft`,
							color: "warning",
						});
					}
				}
			} catch (error) {
				console.error("Sync failed", error);
			} finally {
				this.updatePendingCount();
			}
		},
	},
});
