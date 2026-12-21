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
				!Number(offer.is_recursive) &&
				!Number(offer.rate) &&
				!Number(offer.discount_amount),
		);
		result.gift = offer.apply_item_code || offer.item;
		result.count = Number(offer.given_qty || 1);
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
