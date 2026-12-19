import {
	clearLocalStockCache,
	removeLocalStockEntries,
	setStockCacheReady,
	updateLocalStockCache,
} from "../../stock";
import { getSyncResourceState } from "../syncState";
import {
	buildResourceSyncResult,
	buildScopeSignature,
	persistResourceSyncState,
	refreshSnapshotFromSync,
	type ResourceSyncResult,
	type SyncResponse,
	type SyncScopedProfile,
} from "./common";

type StockFetcher = (args: {
	startAfter?: string | null;
	posProfile: SyncScopedProfile;
	watermark?: string | null;
	schemaVersion?: string | null;
}) => Promise<SyncResponse>;

type StockSyncArgs = {
	posProfile: SyncScopedProfile;
	watermark?: string | null;
	schemaVersion?: string | null;
	fetcher: StockFetcher;
};

function extractChangedStockRows(response: SyncResponse) {
	return (response?.changes || [])
		.map((entry) => entry?.data)
		.filter((row): row is Record<string, any> => !!row?.item_code);
}

function extractDeletedStockCodes(response: SyncResponse) {
	return (response?.deleted || [])
		.map((entry) => {
			const key = String(entry?.key || "");
			return key.startsWith("stock::") ? key.slice("stock::".length) : "";
		})
		.filter(Boolean);
}

export async function syncStockResource(
	args: StockSyncArgs,
): Promise<ResourceSyncResult> {
	const previous = await getSyncResourceState("stock");
	const scopeChanged = previous?.scopeSignature !== buildScopeSignature(args.posProfile);
	// Older versions marked only the first page as complete.
	const effectiveWatermark = scopeChanged || previous?.recordCount == null ? null : args.watermark;
	const changedRows: Record<string, any>[] = [];
	const deletedItemCodes: string[] = [];
	let startAfter: string | null = null;
	let latest = effectiveWatermark || null;
	let response: SyncResponse;
	do {
		response = await args.fetcher({
			posProfile: args.posProfile,
			startAfter,
			watermark: effectiveWatermark,
			schemaVersion: args.schemaVersion,
		});
		if (response.full_resync_required) break;
		const rows = extractChangedStockRows(response);
		changedRows.push(...rows);
		deletedItemCodes.push(...extractDeletedStockCodes(response));
		if (response.next_watermark && (!latest || response.next_watermark > latest)) {
			latest = response.next_watermark;
		}
		const cursor = rows[rows.length - 1]?.item_code;
		if (response.has_more && (!cursor || cursor === startAfter)) {
			throw new Error("Stock sync pagination cursor did not advance");
		}
		startAfter = cursor;
	} while (response.has_more);

	if (response?.full_resync_required) {
		await persistResourceSyncState({
			resourceId: "stock",
			status: "limited",
			posProfile: args.posProfile,
			response,
			watermark: effectiveWatermark,
		});
		return buildResourceSyncResult(
			"stock",
			"limited",
			response,
			effectiveWatermark,
		);
	}

	if (scopeChanged) {
		clearLocalStockCache();
	}

	response = { ...response, next_watermark: latest };
	if (changedRows.length) {
		updateLocalStockCache(changedRows, args.posProfile);
	}

	if (deletedItemCodes.length) {
		removeLocalStockEntries(deletedItemCodes);
	}

	setStockCacheReady(true);
	refreshSnapshotFromSync({
		posProfile: args.posProfile,
		cacheState: {
			stockCacheReady: true,
		},
	});

	await persistResourceSyncState({
		resourceId: "stock",
		status: "fresh",
		posProfile: args.posProfile,
		response,
		watermark: effectiveWatermark,
	});
	return {
		recordCount: effectiveWatermark ? previous?.recordCount : changedRows.length,
		...buildResourceSyncResult("stock", "fresh", response, effectiveWatermark),
	};
}
