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
export function cashReturn(
	original: Row,
	source: Row,
	cashier: string,
	now: Date,
	timezone: string,
) {
	assertSource(source, original);
	if (
		original.doctype !== "Sales Invoice" ||
		original.is_return ||
		original.conversion_rate !== 1 ||
		original.outstanding_amount ||
		original.payments?.length !== 1 ||
		original.payments[0].type !== "Cash" ||
		original.payments[0].amount !== original.grand_total ||
		original.items.some(
			(r: Row) =>
				r.batch_no || r.serial_no || r.sales_order || r.is_free_item,
		)
	)
		throw Error("Checkout: Use web POS for this return.");
	const invoice = structuredClone(original);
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
	invoice.payments[0].amount = invoice.grand_total;
	invoice.payments[0].base_amount = invoice.grand_total;
	const data: Row = { is_return: 1 };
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
