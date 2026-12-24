import { round } from "../../lib/pricingEngine";
type Row = Record<string, any>;
export function taxTotals(total: number, taxes: Row[], precision: number) {
	const money = (value: number) => round(value, precision);
	const enabled = (v: unknown) => Number(v) === 1;
	const inclusive = taxes.reduce(
		(n, t) => n + (enabled(t.included_in_print_rate) ? Number(t.rate) : 0),
		0,
	);
	const net_total = money(total / (1 + inclusive / 100));
	let remaining = money(total - net_total);
	const lastIncluded = taxes
		.map((t) => enabled(t.included_in_print_rate))
		.lastIndexOf(true);
	const calculated = taxes.map((t, i) => {
		const tax_amount =
			i === lastIncluded
				? remaining
				: money((net_total * Number(t.rate)) / 100);
		if (enabled(t.included_in_print_rate))
			remaining = money(remaining - tax_amount);
		return { ...t, tax_amount };
	});
	const tax = money(calculated.reduce((n, t) => n + t.tax_amount, 0)),
		grand_total = money(net_total + tax);
	return { net_total, tax, grand_total, taxes: calculated };
}

// Captured amounts only. ERP closing remains authoritative.
export function tenderSummary(sales: Row[], precision = 2) {
	const groups = new Map<
		string,
		{ currency: string; mode: string; pending: number; submitted: number }
	>();
	for (const sale of sales) {
		if (!sale.own) continue;
		const currency = sale.invoice.currency;
		// ERPNext adds the liability payment on submit. Keep it out of cash received.
        const payments = [...(sale.invoice.payments || [])];
        for (const row of sale.data?.gift_card_redemptions || [])
            payments.push({mode_of_payment:"Gift Card", amount:row.amount});
		for (const payment of payments) {
			const mode = payment.mode_of_payment;
			const key = JSON.stringify([currency, mode]);
			const row = groups.get(key) ?? {
				currency,
				mode,
				pending: 0,
				submitted: 0,
			};
			const state =
				sale.journal?.state === "submitted" ? "submitted" : "pending";
			row[state] = round(row[state] + Number(payment.amount), precision);
			groups.set(key, row);
		}
	}
	return Array.from(groups.values());
}
