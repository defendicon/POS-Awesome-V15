import { describe, expect, it } from "vitest";
import { checkout } from "../src/offline/terminal/checkout";
import { fixture } from "./fixtures/terminalSale";

function terminal() {
	const base = fixture(),
		{ catalog, meta, date } = base;
	const cfg = meta.bootstrap.checkout;
	Object.assign(cfg, {
		terminal_version: 8,
		whole_uoms: ["Box"],
		payment_types: { Till: "Cash", Wire: "Bank" },
		credit: true,
		partial: true,
		returns: true,
		orders: true,
		floor: {
			enabled: true,
			action: "Block",
			minimum_margin_percentage: 0,
			missing_cost_action: "Allow",
		},
	});
	meta.profile.posa_enable_below_cost_guard = 1;
	meta.profile.payments.push({ mode_of_payment: "Wire" });
	catalog.payments[0].mapping.Wire = {
		account: "Bank",
		account_currency: "PKR",
		account_type: "Bank",
	};
	meta.pages = Object.fromEntries(Object.keys(catalog).map((k) => [k, 1]));
	const disk: any = { cart: base.cart, sales: [], revision: 1 };
	const source: any = {};
	const exchange = async (intent: any) => {
		if (disk.lost) throw Error("Interrupted");
		return {
			client_request_id: intent.id,
			return_invoice: "RET",
			replacement_invoice: "NEW",
			reference: "EX1",
		};
	};
	const run = (command: any) =>
		checkout({
			current: { meta, id: "g" },
			command: { revision: disk.revision, ...command },
			access: { user: "U", token: "signed" },
			store: {
				register: () => ({
					...structuredClone(disk),
					change: (draft: any, _request: any, sale: any) => {
						disk.cart = draft;
						disk.revision++;
						if (sale) disk.sales.push({ ...sale, own: true });
					},
				}),
				page: (_: any, k: string) => ({ rows: catalog[k] }),
			},
			check: () => {},
			now: () => date.getTime(),
			exchange,
			source: async () => structuredClone(source),
		});
	const pay = async (fields: any) => {
		const s = await run({ op: "read" });
		return run({
			op: "pay",
			date: s.date,
			id: s.id,
			generation: "g",
			total: s.total,
			...fields,
		});
	};
	return { ...base, cfg, disk, source, run, pay, quote: base.run };
}
describe("profile-aware register", () => {
	it("checks floor after discount using batch-independent stock UOM costs", () => {
		const { catalog, quote, cfg } = terminal();
		const item = catalog.items[0];
		cfg.floor.missing_cost_action = "Block";
		expect(quote).toThrow(/Missing buying/);
		item._buying_prices_by_uom = { Unit: { base_price_list_rate: 17 } };
		expect(quote().items[0].rate).toBe(72);
		cfg.floor.minimum_margin_percentage = 10;
		expect(quote).toThrow(/minimum rate/);
		cfg.floor.action = "POS Supervisor Override";
		expect(quote).toThrow(/supervisor/);
		cfg.floor.action = "Warning Only";
		expect(quote().warnings).toHaveLength(1);
	});
	it("validates fractional quantities and stock-UOM restrictions", () => {
		const { cart, quote, cfg } = terminal();
		Object.assign(cart.lines[0], { qty: 0.5, uom: "Unit" });
		expect(quote().items[0].amount).toBe(9);
		cfg.whole_uoms = ["Unit"];
		expect(quote).toThrow(/whole/);
	});
	it("accepts only a dated direct currency rate", () => {
		const { meta, catalog, quote } = terminal();
		meta.companyCurrency = "USD";
		meta.profile.posa_allow_multi_currency = 1;
		catalog.currencies = [
			{
				from_currency: "PKR",
				to_currency: "USD",
				date: "2030-01-01",
				exchange_rate: 0.01,
			},
		];
		expect(quote).toThrow(/exchange rate/);
		catalog.currencies[0].date = "2025-01-01";
		expect(quote().invoice.conversion_rate).toBe(0.01);
	});
	it("reserves tracked stock and excludes expired batches and duplicate serials", async () => {
		const { catalog, cart, pay, disk, quote } = terminal();
		Object.assign(catalog.items[0], {
			has_batch_no: 1,
			has_serial_no: 1,
			batch_no_data: [
				{ batch_no: "B", batch_qty: 4, expiry_date: "2026-01-01" },
			],
			serial_no_data: [
				{ serial_no: "1", batch_no: "B" },
				{ serial_no: "2", batch_no: "B" },
			],
		});
		Object.assign(cart.lines[0], {
			uom: "Unit",
			qty: 2,
			batch: "B",
			serials: "1,1",
		});
		expect(quote).toThrow(/batch/);
		catalog.items[0].batch_no_data[0].expiry_date = "2026-01-02";
		expect(quote).toThrow(/serial/);
		Object.assign(cart.lines[0], { serials: "1,2" });
		await pay({ mode: "Till", paid: 39.6 });
		expect(disk.sales[0].invoice.items[0].serial_no).toBe("1\n2");
		disk.cart = cart;
		catalog.reservedRows = disk.sales[0].reservations;
		expect(quote).toThrow(/serial/);
	});
	it("captures two profile tenders in a POS Invoice with a consistent receipt", async () => {
		const { meta, pay, disk } = terminal();
		meta.profile.create_pos_invoice_instead_of_sales_invoice = 1;
		await expect(
			pay({
				tenders: [
					{ mode: "Till", amount: 100 },
					{ mode: "Till", amount: 58.4 },
				],
			}),
		).rejects.toThrow(/once/);
		await expect(pay({ tenders: [], credit: true })).rejects.toThrow(
			/authorized/,
		);
		await pay({
			tenders: [
				{ mode: "Till", amount: 100 },
				{ mode: "Wire", amount: 58.4 },
			],
		});
		expect(disk.sales[0].receipt).toMatchObject({
			doctype: "POS Invoice",
			paid_amount: 158.4,
			outstanding_amount: 0,
			payments: [{ account: "Cash" }, { account: "Bank" }],
		});
	});
	it("blocks walk-in credit and records partial credit for permitted customers", async () => {
		const { meta, pay, disk } = terminal();
		meta.profile.customer = "C";
		await expect(pay({ credit: true, tenders: [] })).rejects.toThrow(
			/authorized/,
		);
		meta.profile.customer = "Walk-in";
		await pay({ credit: true, tenders: [{ mode: "Till", amount: 100 }] });
		expect(disk.sales[0].data.is_credit_sale).toBe(1);
		expect(disk.sales[0].receipt.outstanding_amount).toBe(58.4);
	});
	it("rechecks linked orders before capture and preserves row references", async () => {
		const { disk, source, run, pay } = terminal();
		disk.cart = null;
		Object.assign(source, {
			kind: "order",
			name: "SO1",
			currency: "PKR",
			customer: "C",
			total: 22,
			items: [
				{
					item_code: "01",
					rate: 20,
					uom: "Unit",
					qty: 1,
					so_detail: "SOI",
				},
			],
		});
		await run({ op: "order", name: "SO1" });
		await expect(run({ op: "remove", code: "01" })).rejects.toThrow(
			/linked/,
		);
		source.total = 23;
		await expect(pay({ mode: "Till", paid: 22 })).rejects.toThrow(
			/changed/,
		);
		source.total = 22;
		await pay({ mode: "Till", paid: 22 });
		expect(disk.sales[0].invoice.items[0]).toMatchObject({
			sales_order: "SO1",
			so_detail: "SOI",
		});
	});
	it("keeps full refunds separate from sale identity and never releases stock early", async () => {
		const { disk, source, run, pay } = terminal();
		await pay({ mode: "Till", paid: 158.4 });
		const original = disk.sales[0];
		original.journal = { state: "submitted", erp: "S1" };
		Object.assign(source, {
			kind: "return",
			name: "S1",
			currency: "PKR",
			customer: "C",
			total: 158.4,
			items: original.invoice.items,
		});
		await run({ op: "return", id: "one" });
		expect(disk.sales[1].invoice).toMatchObject({
			is_return: 1,
			return_against: "S1",
			paid_amount: -158.4,
			grand_total: -158.4,
			items: [{ qty: -2 }],
		});
		expect(disk.sales[1].receipt.posa_client_request_id).not.toBe("one");
		expect(disk.sales[1].reservations).toEqual([]);
		await expect(run({ op: "return", id: "one" })).rejects.toThrow(
			/Already/,
		);
	});
	it("rechecks partial return quantities, cash, whole UOM, and remaining stock on repeat", async () => {
		const { disk, source, run, pay } = terminal();
		await pay({ mode: "Till", paid: 158.4 });
		const original = disk.sales[0];
		original.journal = { state: "submitted", erp: "S1" };
		Object.assign(source, {
			kind: "partial",
			name: "S1",
			currency: "PKR",
			customer: "C",
			total: 158.4,
			items: original.invoice.items,
			remaining: { "01": 2 },
			refundable: 158.4,
		});
		const request = {
			op: "return",
			id: "one",
			quantities: [1],
			refund: 79.2,
		};
		expect(
			(await run({ ...request, op: "returnOptions" })).lines[0].max,
		).toBe(2);
		expect((await run({ ...request, op: "quoteReturn" })).refund).toBe(
			79.2,
		);
		for (const quantities of [[0], [3], [-1], [0.5], []])
			await expect(run({ ...request, quantities })).rejects.toThrow();
		await expect(run({ ...request, refund: 80 })).rejects.toThrow(
			/Confirm/,
		);
		await run(request);
		expect(disk.sales[1].invoice).toMatchObject({
			grand_total: -79.2,
			net_total: -72,
			total_taxes_and_charges: -7.2,
			items: [{ qty: -1, stock_qty: -4 }],
			payments: [{ amount: -79.2 }],
		});
		await expect(run(request)).rejects.toThrow(/Already/);
		disk.sales[1].journal = { state: "submitted", erp: "R1" };
		await expect(run(request)).rejects.toThrow(/review/);
		source.remaining["01"] = 1;
		source.refundable = 79.2;
		await run(request);
		expect(disk.sales).toHaveLength(3);
	});
	it("uses one header discount before VAT with combined limits", () => {
		const { cart, catalog, quote } = terminal();
		cart.lines[0].discount = 0;
		catalog.rules.push({
			name: "Volume",
			apply_on: "Transaction",
			min_amt: 150,
			discount_percentage: 10,
			rate_or_discount_type: "Discount Percentage",
			rate_or_discount: 10,
		});
		expect(quote().invoice).toMatchObject({
			discount_amount: 16,
			net_total: 144,
			grand_total: 158.4,
		});
		cart.lines[0].discount = 5;
		catalog.rules[0].rate_or_discount = 15;
		expect(quote).toThrow(/limits/);
	});
	it("reserves separate gift stock and blocks tracked gifts", async () => {
		const { cart, catalog, cfg, quote, run } = terminal();
		cfg.floor.enabled = false;
		Object.assign(cart.lines[0], { discount: 0, qty: 2, uom: "Unit" });
		catalog.items.push({
			item_code: "G",
			stock_uom: "Each",
			is_stock_item: 1,
		});
		catalog.stock.push({ item_code: "G", actual_qty: 1 });
		catalog.rules.push({
			target_type: "all",
			is_free_item_rule: 1,
			free_item: "G",
			free_qty: 1,
			min_qty: 2,
		});
		expect((await run({ op: "read" })).gifts[0].item_code).toBe("G");
		expect(quote().gifts[0].item_code).toBe("G");
		catalog.items[1].has_serial_no = 1;
		expect(quote).toThrow(/promotion/);
	});
	it("keeps conditional rules scoped to the applicable product", () => {
		const { catalog, quote } = terminal();
		catalog.rules.push({
			target_type: "item_code",
			target_value: "other",
			condition: true,
		});
		expect(quote().invoice.grand_total).toBe(158.4);
		catalog.rules[0].target_value = "01";
		expect(quote).toThrow(/Complex/);
	});
	it("separates pending and submitted payments by cashier and currency", async () => {
		const { pay, disk, run } = terminal();
		await pay({ mode: "Till", paid: 158.4 });
		const sale = disk.sales[0];
		disk.sales.push(
			{ ...sale, own: false },
			{
				...sale,
				journal: { state: "submitted" },
				invoice: {
					...sale.invoice,
					payments: [{ mode_of_payment: "Till", amount: -10 }],
				},
			},
			{ ...sale, invoice: { ...sale.invoice, currency: "USD" } },
		);
		expect((await run({ op: "read" })).tenders).toEqual([
			{ currency: "PKR", mode: "Till", submitted: -10, pending: 158.4 },
			{ currency: "USD", mode: "Till", submitted: 0, pending: 158.4 },
		]);
	});
	it("pins the exchange request across a lost response and only collects the difference", async () => {
		const { disk, source, run, pay, cfg, meta } = terminal();
		cfg.exchange = true;
		meta.profile.customer = "C";
		await pay({ mode: "Till", paid: 158.4 });
		const original = disk.sales[0];
		original.journal = { state: "submitted", erp: "S1" };
		Object.assign(source, {
			kind: "return",
			name: "S1",
			currency: "PKR",
			customer: "C",
			total: 158.4,
			items: original.invoice.items,
		});
		await run({ op: "add", code: "01", qty: 8 });
		const state = await run({ op: "read" });
		expect(state.exchange).toBeUndefined();
		await run({
			op: "exchange",
			id: state.id,
			original: "one",
			mode: "Till",
			total: 176,
			date: state.date,
			difference: 17.6,
		});
		expect(disk.cart.exchange.sale.payments[0].amount).toBe(17.6);
		expect(disk.cart.exchange.credit.payments).toEqual([]);
		disk.lost = true;
		await expect(
			run({ op: "finishExchange", id: state.id }),
		).rejects.toThrow(/Interrupted/);
		await expect(run({ op: "clearCart", id: state.id })).rejects.toThrow(
			/Recover/,
		);
		expect((await run({ op: "read" })).exchange.id).toBe(state.id);
		disk.lost = false;
		await run({ op: "finishExchange", id: state.id });
		expect(disk.cart).toBeNull();
		expect(disk.sales[1].journal.state).toBe("submitted");
		expect((await run({ op: "history" })).pending).toHaveLength(0);
	});
	it("keeps same-item free units in stock and invoice totals", () => {
		const { cfg, cart, catalog, quote } = terminal();
		cfg.floor.enabled = false;
		Object.assign(cart.lines[0], { uom: "Unit", qty: 2, discount: 0 });
		catalog.rules.push({
			target_type: "all",
			same_item: 1,
			free_qty: 1,
			min_qty: 2,
			is_free_item_rule: 1,
		});
		expect(quote().invoice).toMatchObject({
			total_qty: 3,
			grand_total: 44,
			items: [{ amount: 40 }, { is_free_item: 1, amount: 0 }],
		});
		catalog.stock[0].actual_qty = 2;
		expect(quote).toThrow(/free units/);
	});
});
