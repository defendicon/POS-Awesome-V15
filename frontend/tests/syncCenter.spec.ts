// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { createPinia, setActivePinia } from "pinia";
import { expect, it } from "vitest";
import { db, initPromise, KEY_TABLE_MAP, setSyncResourceStates } from "../src/offline/index";
import { verifyOfflineData } from "../src/posapp/services/verifyOfflineData";
import { useSyncCenter } from "../src/posapp/stores/syncCenter";
import { useOfflineSyncStore } from "../src/posapp/stores/offlineSyncStore";

it("requires persisted scoped data before showing 100% and reports background activity separately", async () => {
	await initPromise;
	setActivePinia(createPinia());
	const profile = { name: "P", company: "C", warehouse: "W", modified: "m",
		selling_price_list: "Retail", payments: [{ mode_of_payment: "Cash" }] };
	const saved = async (key: string, value: unknown) =>
		db.table(KEY_TABLE_MAP[key] || "keyval").put({ key, value });
	await saved("pos_opening_storage", { pos_profile: profile, pos_opening_shift: { name: "S", user: "u" } });
	await saved("bootstrap_snapshot", {
		build_version: "b", profile_name: "P", profile_modified: "m", opening_shift_name: "S",
		opening_shift_user: "u", prerequisites: {
			pos_profile: "ready", pos_opening_shift: "ready", payment_methods: "ready",
			items_cache_ready: "ready", customers_cache_ready: "ready", tax_inclusive: "ready",
			pricing_rules_snapshot: "ready", pricing_rules_context: "ready", stock_cache_ready: "ready",
		},
	});
	await saved("tax_inclusive", false);
	await saved("offers_cache", { profileName: "P", offers: [] });
	await saved("pricing_rules_snapshot", []);
	await saved("pricing_rules_context", JSON.stringify({ company: "C", price_list: "Retail", currency: "PKR" }));
	await saved("local_stock_cache", { "002": 12 });
	await saved("price_list_meta_cache", { p: { data: { price_lists: ["Retail"] } } });
	await saved("payment_method_currency_cache", { c: { data: { Cash: "PKR" } } });
	await db.table("items").put({ item_code: "002", profile_scope: "P_W" });
	await db.table("customers").put({ name: "ZZZ" });
	await db.table("item_price_records").put({ name: "Unit" });
	const states = ["items", "customers", "item_prices", "stock", "pricing_rules", "offers",
		"price_list_meta", "payment_method_currencies", "bootstrap_config"].map((resourceId) => ({
		resourceId, status: "fresh", lastSyncedAt: new Date().toISOString(),
		scopeSignature: JSON.stringify({ profile: "P", company: "C", warehouse: "W" }),
		recordCount: ["offers", "pricing_rules"].includes(resourceId) ? 0 : 1, verifiedPriceCount: 2,
	})) as any;
	await setSyncResourceStates(states);
	const sync = useOfflineSyncStore();
	sync.setResourceStates(states);
	const center = useSyncCenter();
	const verify = () => verifyOfflineData(profile, "u", "b", "S");
	center.checks = await verify();
	center.checking = false;
	center.queueReady = true;
	expect(center.rows.filter((row) => !row.ready).map((row) => row.id)).toEqual(["item_prices"]);
	expect(center.percent).toBeLessThan(100);
	await db.table("item_price_records").put({ name: "Doz" });
	center.checks = await verify();
	expect(center.percent).toBe(100);
	center.queueReady = false;
	expect(center.percent).toBe(99);
	center.queueReady = true;
	center.startup = true;
	expect(center.percent).toBe(99);
	center.startup = false;
	center.invoiceLoading = true;
	const syncing = center.trackInvoiceSync(async () => 1);
	center.loading = { customers: { status: "Loading", done: 10, total: 20 } };
	expect(center.activities).toEqual(["Loading customers", "Loading invoices", "Syncing invoices"]);
	expect(center.percent).toBeLessThan(100);
	await syncing;
	expect(center.syncingInvoices).toBe(false);
	center.loading = {};
	expect(center.ready).toBe(true);
	await saved("tax_inclusive", null);
	await saved("offers_cache", { profileName: "Other", offers: [] });
	center.checks = await verify();
	expect(center.rows.filter((row) => !row.ready).map((row) => row.id)).toEqual(["bootstrap_config", "offers"]);
	expect(center.percent).toBeLessThan(100);
});
