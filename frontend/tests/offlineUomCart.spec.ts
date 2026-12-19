// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { createPinia, setActivePinia } from "pinia";
import { expect, it, vi } from "vitest";
import { initPromise, setManualOffline, verifyStoredItemPrices } from "../src/offline/index";
import { itemPriceRepository } from "../src/offline/repositories";
import { runSupportedOfflineSyncResource } from "../src/offline/sync/resourceRunner";
import { getSyncResourceDefinitions } from "../src/offline/sync/resourceRegistry";
import { getSyncResourceState } from "../src/offline/sync/syncState";
import { get_price_list } from "../src/posapp/components/pos/invoice_utils/customer";
import { calc_uom } from "../src/posapp/components/pos/invoice_utils/stock";
import { useStockUtils } from "../src/posapp/composables/pos/shared/useStockUtils";

it("repairs a missing Doz price and uses it on the first disconnected cart change", async () => {
	await initPromise;
	setActivePinia(createPinia());
	const profile = { name: "Counter", selling_price_list: "Retail Selling", currency: "PKR" };
	const unit = {
		name: "IP-1", item_code: "002", price_list: profile.selling_price_list,
		currency: "PKR", selling: 1, uom: "Unit", price_list_rate: 120,
		valid_from: "2026-01-01",
	};
	const dozen = { ...unit, name: "IP-2", uom: "Doz", price_list_rate: 960 };
	const resource = getSyncResourceDefinitions().find((entry) => entry.id === "item_prices")!;
	const watermark = "2026-12-18 10:00:00";
	const callOfflineSyncMethod = vi.fn(async (_method, args) => ({
		scope: { price_lists: [unit.price_list], record_count: 2 },
		changes: args.watermark ? [] : [{ data: args.offset ? dozen : unit }],
		has_more: !args.watermark && !args.offset,
		next_offset: 1,
		next_watermark: watermark,
	}));
	await itemPriceRepository.replaceAll([unit]);
	const result = await runSupportedOfflineSyncResource({
		resource, posProfile: profile, callOfflineSyncMethod,
		getPersistedState: async () => ({ resourceId: resource.id, watermark } as any),
	});
	expect(result.status).toBe("fresh");
	expect(callOfflineSyncMethod).toHaveBeenCalledTimes(3);
	const state = (await getSyncResourceState("item_prices"))!;
	expect(state.watermark).toBe(watermark);
	await verifyStoredItemPrices(state);
	expect(state.status).toBe("fresh");

	const item = {
		item_code: "002", stock_uom: "Unit", uom: "Unit", qty: 1, conversion_factor: 1,
		rate: 120, price_list_rate: 120, base_rate: 120, base_price_list_rate: 120,
		item_uoms: [{ uom: "Unit", conversion_factor: 1 }, { uom: "Doz", conversion_factor: 12 }],
	};
	const context = {
		pos_profile: profile, customer: "zzz", posting_date: "2026-12-19",
		get_price_list() { return get_price_list(this); },
		flt: Number, calc_stock_qty: useStockUtils().calcStockQty,
	};
	setManualOffline(true);
	try {
		await calc_uom(context, item, "Doz");
		expect(item).toMatchObject({ price_list_rate: 960, rate: 960, amount: 960, stock_qty: 12 });
		await calc_uom(context, item, "Unit");
		expect(item).toMatchObject({ rate: 120, amount: 120, stock_qty: 1 });
		await itemPriceRepository.upsertMany([{ ...dozen, uom: "DOZ " }]);
		await calc_uom(context, item, "Doz");
		expect(item).toMatchObject({ rate: 960, amount: 960, stock_qty: 12 });
	} finally {
		setManualOffline(false);
	}
	await itemPriceRepository.deleteByNames(["IP-2"]);
	await verifyStoredItemPrices(state);
	expect(state).toMatchObject({ status: "stale", watermark: null });
	await expect(runSupportedOfflineSyncResource({
		resource, posProfile: profile, getPersistedState: async () => state,
		callOfflineSyncMethod: async () => ({
			scope: { price_lists: [unit.price_list], record_count: 2 },
			changes: [{ data: unit }],
		}),
	})).rejects.toThrow("Incomplete Item Price sync");
});
