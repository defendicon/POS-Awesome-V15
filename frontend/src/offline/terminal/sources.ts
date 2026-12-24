import { taxTotals } from "./totals";
import { captureOfflineInvoiceTime } from "../invoiceTimestamp";
import {
	ensureInvoiceSubmissionIdentity,
	generateClientRequestId,
} from "../idempotency";
type Row = Record<string, any>;

export function assertSource(source: Row, invoice: Row) {
	if (
		!source ||
		source.customer !== invoice.customer ||
		source.currency !== invoice.currency ||
		Number(source.total) !== invoice.grand_total ||
		!Array.isArray(source.items) ||
		source.items.length !== invoice.items.length ||
		source.items.some((r: Row, i: number) => {
			const line = invoice.items[i];
			return (
				r.item_code !== line.item_code ||
				r.uom !== line.uom ||
				Number(r.qty) !== line.qty ||
				Number(r.rate) !== line.rate ||
				(source.kind === "order" &&
					(!r.so_detail ||
						r.so_detail !== line.so_detail ||
						line.sales_order !== source.name))
			);
		})
	)
		throw Error(
			"Checkout: Source quantities, amounts or prices changed. Use web POS to review.",
		);
}
export function localReturnSource(
	original: Row,
	name: string,
	sales: Row[],
	settings: Row,
	now: Date,
) {
	const stamp: Row = {};
	captureOfflineInvoiceTime(stamp, now, settings.timezone);
	const days =
		(Date.parse(stamp.posting_date) - Date.parse(original.posting_date)) /
		86400000;
	if (
		!(days >= 0) ||
		(settings.return_days !== null && !(days <= settings.return_days))
	)
		throw Error("Checkout: Check the original return window online.");
	const prior = sales.filter((s) => s.invoice.return_against === name);
	const remaining = Object.fromEntries(
		original.items.map((r: Row) => [r.item_code, r.qty]),
	);
	let refundable =
		original.grand_total - Number(original.outstanding_amount || 0);
	for (const { invoice } of prior) {
		refundable += invoice.grand_total;
		for (const r of invoice.items)
			remaining[r.item_code] = round(remaining[r.item_code] + r.qty, 6);
	}
	return {
		name,
		kind: "partial",
		items: original.items,
		customer: original.customer,
		currency: original.currency,
		total: original.grand_total,
		remaining,
		refundable: round(refundable, settings.precision),
	};
}
export function cashReturn(
	original: Row,
	source: Row,
	cashier: string,
	now: Date,
	timezone: string,
	selection?: { quantities: number[]; settings: Row; credit?: boolean },
) {
	assertSource(source, original);
	if (
		original.doctype !== "Sales Invoice" ||
		original.is_return ||
		original.loyalty_amount ||
		original.giftCardAmount ||
		original.discount_amount ||
		original.conversion_rate !== 1 ||
		(!selection?.credit &&
			(original.outstanding_amount ||
				original.payments?.length !== 1 ||
				original.payments[0].type !== "Cash" ||
				original.payments[0].amount !== original.grand_total)) ||
		original.items.some(
			(r: Row) =>
				(!selection && (r.batch_no || r.serial_no)) ||
				r.sales_order ||
				r.is_free_item,
		)
	)
		throw Error("Checkout: Use web POS for this return.");
	const invoice = structuredClone(original);
	delete invoice.posa_below_cost_override;
	delete invoice.posa_below_cost_override_reason;
	if (selection) {
		const { quantities, settings } = selection;
		if (
			!Array.isArray(quantities) ||
			quantities.length !== invoice.items.length ||
			!Array.isArray(settings.whole_uoms)
		)
			throw Error("Checkout: Select valid return lines.");
		const money = (n: number) => round(n, settings.precision);
		invoice.items = invoice.items.filter((line: Row, i: number) => {
			const qty = quantities[i] ?? NaN;
			if (qty === 0) return false;
			const remote = source.items[i];
			if (
				(line.batch_no || "") !== (remote.batch_no || "") ||
				(line.serial_no || "") !== (remote.serial_no || "") ||
				(line.serial_no && qty !== line.qty)
			)
				throw Error(
					"Checkout: Verify original batch and return the entire serial line in web POS if changed.",
				);
			const stock = round(qty * line.conversion_factor, 6);
			if (
				!Number.isFinite(qty) ||
				qty <= 0 ||
				round(qty, 6) !== qty ||
				!(stock > 0) ||
				qty > line.qty ||
				!(qty <= source.remaining[line.item_code]) ||
				(settings.whole_uoms.includes(line.uom) &&
					!Number.isInteger(qty)) ||
				(settings.whole_uoms.includes(line.stock_uom) &&
					!Number.isInteger(stock))
			)
				throw Error(
					"Checkout: Invalid remaining quantity for " +
						line.item_code,
				);
			Object.assign(line, {
				qty,
				stock_qty: stock,
				amount: money(qty * line.rate),
			});
			return true;
		});
		const total = money(
			invoice.items.reduce((n: number, r: Row) => n + r.amount, 0),
		);
		const { tax, net_total, grand_total, taxes } = taxTotals(
			total,
			invoice.taxes,
			settings.precision,
		);
		if (
			!(
				grand_total > 0 &&
				grand_total <= source.refundable &&
				grand_total <= original.grand_total
			)
		)
			throw Error("Checkout: Check available refund amount.");
		Object.assign(invoice, {
			total,
			total_qty: invoice.items.reduce(
				(n: number, r: Row) => n + r.qty,
				0,
			),
			net_total,
			grand_total,
			taxes,
			total_taxes_and_charges: tax,
			paid_amount: grand_total,
		});
	}
	invoice.is_return = 1;
	invoice.return_against = source.name;
	invoice.ignore_pricing_rule = 1;
	invoice.posa_cashier = cashier;
	invoice.posa_client_request_id = generateClientRequestId("inv");
	delete invoice._posa_offline_created_at;
	invoice.set_posting_time = 0;
	captureOfflineInvoiceTime(invoice, now, timezone);
	for (const key of [
		"total_qty",
		"total",
		"net_total",
		"grand_total",
		"total_taxes_and_charges",
		"paid_amount",
	])
		invoice[key] = -invoice[key];
	for (const row of invoice.items) {
		row.qty = -row.qty;
		row.stock_qty = -row.stock_qty;
		row.amount = -row.amount;
	}
	for (const row of invoice.taxes) row.tax_amount = -row.tax_amount;
	if (selection?.credit) {
		invoice.is_pos = 0;
		invoice.payments = [];
		invoice.paid_amount = 0;
		invoice.outstanding_amount = invoice.grand_total;
	} else {
		invoice.payments[0].amount = invoice.grand_total;
		invoice.payments[0].base_amount = invoice.grand_total;
	}
	const data: Row = {
		is_return: 1,
		...(selection?.credit ? { is_credit_sale: 1 } : {}),
	};
	ensureInvoiceSubmissionIdentity(invoice, data);
	return { invoice, data };
}

import { round } from "../../lib/pricingEngine";
export function exchangeIntent(
	credit: Row,
	sale: Row,
	mode: string,
	account: string,
	precision: number,
	reservations: Row[],
) {
	if (
		!sale.posa_client_request_id ||
		sale.doctype !== "Sales Invoice" ||
		sale.customer !== credit.customer ||
		sale.currency !== credit.currency ||
		sale.conversion_rate !== 1 ||
		sale.items.some((r: Row) => r.is_free_item || r.sales_order)
	)
		throw Error(
			"Checkout: Exchange requires a matching customer and Sales Invoice.",
		);
	const id = sale.posa_client_request_id;
	const difference = round(sale.grand_total + credit.grand_total, precision);
	const paid = Math.max(0, difference);
	if (paid && !account)
		throw Error(
			"Checkout: Select a profile cash account for the difference.",
		);
	Object.assign(credit, {
		is_pos: 0,
		payments: [],
		paid_amount: 0,
		outstanding_amount: credit.grand_total,
		posa_client_request_id: id + "-return",
	});
	Object.assign(sale, {
		payments: paid
			? [
					{
						amount: paid,
						base_amount: paid,
						mode_of_payment: mode,
						account,
						type: "Cash",
					},
				]
			: [],
		paid_amount: paid,
		outstanding_amount: round(sale.grand_total - paid, precision),
	});
	return { id, sale, credit, difference, reservations };
}
