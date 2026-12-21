import { webQueries } from "../../offline/storage/webQueries";
import { db, flushPersistQueue, KEY_TABLE_MAP, memoryInitPromise, buildItemStorageScope,
	getStoredItemsCountByScope, listSyncResourceStates } from "../../offline/index";
import { validateBootstrapSnapshot } from "../../offline/bootstrapSnapshot";
import { evaluateOfflineReadiness } from "../utils/offlineReadiness";

export type Verification = {
	id: string;
	label: string;
	ready: boolean;
	count?: number;
	error: string;
	lastSyncedAt: string | null;
};

async function stored(key: string) {
	return webQueries(db).value(key, KEY_TABLE_MAP[key] || "keyval");
}

export async function verifyOfflineData(profile: any, user: string, build: string, shift: string) {
	await memoryInitPromise;
	await flushPersistQueue();
	const [states, snapshot, opening, tax, prices, items, customers, rules, targets,
		offers, stock, lists, methods, currencies, ruleContext] = await Promise.all([
		listSyncResourceStates(), stored("bootstrap_snapshot"), stored("pos_opening_storage"),
		stored("tax_inclusive"), webQueries(db).count("item_price_records"),
		getStoredItemsCountByScope(buildItemStorageScope(profile)), webQueries(db).count("customers"),
		stored("pricing_rules_snapshot"), webQueries(db).count("pricing_rule_records"),
		stored("offers_cache"), stored("local_stock_cache"), stored("price_list_meta_cache"),
		stored("payment_method_currency_cache"), stored("currency_options_cache"), stored("pricing_rules_context"),
	]);
	const validation = validateBootstrapSnapshot(snapshot, {
		profileName: profile.name, profileModified: profile.modified, buildVersion: build, sessionUser: user,
	});
	const extras = [["price_list_meta", "Price lists"], ["payment_method_currencies", "Payment methods"],
		["offers", "Offers"]];
	if (Number(profile.posa_allow_multi_currency)) extras.push(["currency_matrix", "Currencies"]);
	const report = evaluateOfflineReadiness(profile, snapshot, states, user, Date.now(), extras);
	const profileKey = profile.name.trim().toLowerCase();
	const mapping = methods?.[profile.company?.trim().toLowerCase()]?.data;
	const payments = profile.payments || [];
	let contextMatches = false;
	if (typeof ruleContext === "string") {
		try {
			const context = JSON.parse(ruleContext);
			contextMatches = context?.company === profile.company && !!context.price_list && !!context.currency;
		} catch {
			// A corrupt context cannot identify which selling rules were saved.
			contextMatches = false;
		}
	}
	const prerequisites = snapshot?.prerequisites || {};
	const counts: Record<string, number> = {
		items, customers, item_prices: prices, pricing_rules: targets,
		offers: offers?.offers?.length, stock: Object.keys(stock || {}).length,
	};
	const checks: Record<string, boolean> = {
		bootstrap_config: validation.mode === "normal" && !!shift && !!user &&
			opening?.pos_opening_shift?.name === shift && opening?.pos_opening_shift?.user === user &&
			opening?.pos_profile?.name === profile.name && opening.pos_profile.company === profile.company &&
			opening.pos_profile.warehouse === profile.warehouse &&
			opening.pos_profile.selling_price_list === profile.selling_price_list &&
			prerequisites.tax_inclusive === "ready" && typeof tax === "boolean",
		price_list_meta: lists?.[profileKey]?.data?.price_lists?.includes(profile.selling_price_list),
		payment_method_currencies: payments.length > 0 && payments.every((p: any) => !!mapping?.[p.mode_of_payment]),
		currency_matrix: !!currencies?.[profileKey]?.data?.length,
		items: items > 0 && prerequisites.items_cache_ready === "ready",
		customers: customers > 0 && prerequisites.customers_cache_ready === "ready",
		pricing_rules: Array.isArray(rules) && contextMatches && prerequisites.pricing_rules_context === "ready" &&
			prerequisites.pricing_rules_snapshot === "ready",
		offers: offers?.profileName === profile.name && Array.isArray(offers.offers),
		stock: !!stock && prerequisites.stock_cache_ready === "ready",
		item_prices: true,
	};
	return report.rows.map((row): Verification => {
		const state = states.find((entry) => entry.resourceId === row.id);
		const expected = row.id === "item_prices" ? state?.verifiedPriceCount : state?.recordCount;
		const count = counts[row.id];
		const matches = !(row.id in counts) || (count != null && expected != null &&
			(row.id === "stock" ? count >= expected : count === expected));
		const ready = row.status === "ready" && !!checks[row.id] && matches;
		return {
			id: row.id, label: row.id === "item_prices" ? "Prices / UOM" : row.label, count, ready, lastSyncedAt: row.lastSyncedAt,
			error: ready ? "" : row.status !== "ready" ? row.message : "Saved data could not be verified",
		};
	});
}
