import { round, inDateRange } from "../../lib/pricingEngine";
type Row = Record<string, any>;
function ensure(
	ok: unknown,
	message = "Review this offer online.",
): asserts ok {
	if (!ok) throw Error("Checkout: " + message);
}

export async function couponKey(salt: string, code: string) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(salt + code.trim().toUpperCase()),
	);
	return Array.from(new Uint8Array(digest), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}

// Resolve the same POS Offer targets as the web cart. The server revalidates every redemption.
export async function localOffer(
	settings: Row,
	invoice: Row,
	catalog: Row,
	code: string,
	name: string,
	sales: Row[],
	generation: string,
	today: string,
) {
	const { coupons, rules, salt } = settings.promotions;
	ensure(
		invoice.posting_date === today &&
			invoice.doctype === "Sales Invoice" &&
			!invoice.is_return,
		"Offers require today's Sales Invoice.",
	);
	if (code) {
		const match = coupons[await couponKey(salt, code)];
		ensure(
			match &&
				(!match.customer || match.customer === invoice.customer) &&
				inDateRange(today, match.valid_from, match.valid_upto),
			"Coupon unavailable for this customer or date. Refresh the profile online.",
		);
		const used = sales.filter((s) =>
			s.invoice.posa_coupons?.some(
				(r: Row) => r.applied && r.coupon_code === code,
			),
		);
		const reserved = used.filter(
			(s) =>
				s.journal.state !== "submitted" ||
				s.journal.generation === generation,
		);
		ensure(
			!(
				Number(match.maximum_use) > 0 &&
				Number(match.used || 0) + reserved.length >=
					Number(match.maximum_use)
			),
			"No coupon uses remaining.",
		);
		ensure(
			!Number(match.one_use) ||
				!used.some((s) => s.invoice.customer === invoice.customer),
			"Coupon already used for this customer.",
		);
		name = match.pos_offer;
	}
	const offer = rules.find((r: Row) => r.name === name);
	ensure(
		offer &&
			Boolean(Number(offer.coupon_based)) === Boolean(code) &&
			inDateRange(today, offer.valid_from, offer.valid_upto),
	);
	const scope = offer.apply_on;
	const applicable = invoice.items.filter((r: Row) => {
		if (r.sales_order || r.is_free_item) return false;
		if (scope === "Transaction") return true;
		const item = catalog.items.find(
			(i: Row) => i.item_code === r.item_code,
		);
		if (scope === "Item Code") return offer.item === r.item_code;
		if (scope === "Brand")
			return offer.brand && offer.brand === item?.brand;
		return (
			scope === "Item Group" &&
			offer.item_group &&
			offer.item_group === item?.item_group
		);
	});
	const qty = applicable.reduce((n: number, r: Row) => n + r.stock_qty, 0);
	const amount = applicable.reduce(
		(n: number, r: Row) => n + r.stock_qty * r.price_list_rate,
		0,
	);
	ensure(
		applicable.length &&
			qty >= Number(offer.min_qty || 0) &&
			amount >= Number(offer.min_amt || 0) &&
			(!Number(offer.max_qty) || qty <= offer.max_qty) &&
			(!Number(offer.max_amt) || amount <= offer.max_amt),
		"Offer thresholds not met.",
	);
	const total = invoice.total;
	const result: Row = {
		name,
		code,
		customer: invoice.customer,
		total,
		kind: offer.offer,
		scope,
		amount: 0,
	};
	if (offer.offer === "Give Product") {
		ensure(
			offer.apply_type === "Item Code" &&
				!Number(offer.replace_item) &&
				!Number(offer.replace_cheapest_item) &&
				!Number(offer.rate) &&
				!Number(offer.discount_amount),
		);
		result.gift = offer.apply_item_code || offer.item;
		result.count = Number(offer.given_qty || 1);
		if (Number(offer.is_recursive)) {
			const step = Number(offer.recurse_for || 1);
			const offset = Number(offer.apply_recursion_over || 0);
			ensure(step > 0 && offset >= 0);
			const cycles = Math.max(0, qty - offset) / step;
			result.count *= Number(offer.round_free_qty)
				? Math.floor(cycles)
				: cycles;
		}
		ensure(
			result.gift &&
				Number.isSafeInteger(result.count) &&
				result.count > 0,
		);
	} else {
		ensure(
			offer.offer === "Grand Total" &&
				["Discount Amount", "Discount Percentage"].includes(
					offer.discount_type,
				),
		);
		result.amount = round(
			offer.discount_type === "Discount Amount"
				? Number(offer.discount_amount)
				: (total * Number(offer.discount_percentage)) / 100,
			settings.precision,
		);
		ensure(result.amount > 0 && result.amount < total);
	}
	return { offer: result };
}

// Resolve a quantity bracket once per rule, then let the existing pricing engine
// handle dates, customer, currency, priority and discount limits on each line.
export function resolveMixedQuantities(
	rules: Row[],
	lines: Row[],
	version: number,
) {
	if (!(version >= 12)) return rules;
	const totals = new Map<string, number>();
	return rules.flatMap((rule) => {
		if (
			!Number(rule.mixed_conditions) ||
			!rule.rule_name ||
			rule.apply_on !== "Item Code" ||
			rule.target_type !== "item_code" ||
			rule.uom ||
			rule.condition ||
			rule.apply_rule_on_other ||
			Number(rule.is_cumulative) ||
			Number(rule.is_recursive) ||
			rule.free_item ||
			Number(rule.apply_per_threshold) ||
			Number(rule.is_free_item_rule) ||
			(rule.slabs?.length &&
				(rule.slabs.length !== 1 ||
					rule.slabs[0].min_qty !== rule.min_qty ||
					rule.slabs[0].rate_or_discount !==
						rule.rate_or_discount)) ||
			Number(rule.min_amt || rule.min_amount) ||
			Number(rule.max_amt || rule.max_amount) ||
			!["Discount Percentage", "Discount Amount"].includes(
				rule.rate_or_discount_type,
			)
		)
			return [rule];
		if (!totals.has(rule.rule_name)) {
			const codes = new Set(
				rules
					.filter(
						(r) =>
							r.rule_name === rule.rule_name &&
							r.target_type === "item_code",
					)
					.map((r) => r.target_value),
			);
			totals.set(
				rule.rule_name,
				round(
					lines.reduce(
						(sum, l) => sum + (codes.has(l.code) ? l.stock_qty : 0),
						0,
					),
					6,
				),
			);
		}
		const qty = totals.get(rule.rule_name)!;
		if (
			qty < Number(rule.min_qty || 0) ||
			(Number(rule.max_qty) > 0 && qty > Number(rule.max_qty))
		)
			return [];
		return [
			{ ...rule, slabs: [], mixed_conditions: 0, min_qty: 0, max_qty: 0 },
		];
	});
}
