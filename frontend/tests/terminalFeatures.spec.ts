import {
	fillRemainder,
	cashSettlement,
} from "../src/offline/terminal/settlement";
import { deliver } from "../src/offline/terminal/replay";
import { uploadShift } from "../src/offline/terminal/shifts";
import { couponKey } from "../src/offline/terminal/promotions";
import { describe, expect, it } from "vitest";
import { checkout } from "../src/offline/terminal/checkout";
import { fixture } from "./fixtures/terminalSale";

function terminal() {
	const base = fixture(),
		{ catalog, meta, date } = base;
	Object.assign(meta, {
		register: "M",
		rewardBook: {
			marker: "M",
			reservation: 1,
			stamp: 1,
			salt: "salt",
			gift: {},
			loyalty: {},
		},
	});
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
			access: { user: "U", token: "signed", supervisor: disk.supervisor },
			store: {
				customers: { list: async () => disk.customers || [] },
				balances: {
					save: async (key: any, row: any) => {
						disk.balance = { key: JSON.stringify(key), row };
					},
					load: async (key: any) =>
						disk.balance?.key === JSON.stringify(key)
							? disk.balance.row
							: null,
				},
				register: () => ({
					...structuredClone({ ...disk, review: undefined }),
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
			reward: async () => ({
				...disk.reward,
				marker: "M",
				reservation: 1,
			}),
			review: async (request: any) => disk.review(request),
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
	it("fills split balances at currency precision and rejects excess bank payments", async () => {
		const rows = [
			{ mode: "Till", amount: 0 },
			{ mode: "Wire", amount: 68.125 },
		];
		fillRemainder(100, rows, 0, 3);
		expect(rows[0]!.amount).toBe(31.875);
		expect(cashSettlement(100, rows, ["Till"], 3).due).toBe(0);
		const { pay } = terminal();
		await expect(
			pay({
				cashReceived: true,
				tenders: [{ mode: "Wire", amount: 200 }],
			}),
		).rejects.toThrow(/exact/);
	});
	it("returns physical change once and posts only net cash to ERPNext", async () => {
		const { pay, disk } = terminal();
		await pay({
			cashReceived: true,
			tenders: [
				{ mode: "Till", amount: 150 },
				{ mode: "Wire", amount: 58.4 },
			],
		});
		const sale = disk.sales[0];
		expect(sale.cashChange).toEqual({ received: 150, returned: 50 });
		expect(sale.invoice.payments[0].amount).toBe(100);
		expect(sale.invoice.paid_amount).toBe(158.4);
		expect(sale.invoice.cashChange).toBeUndefined();
		expect(sale.receipt.payments).toEqual(sale.invoice.payments);
	});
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
	it("uses selected posting date for quote and preserves capture time", async () => {
		const { run, pay, disk, cfg, date } = terminal();
		await expect(run({ op: "date", date: "2025-01-02" })).rejects.toThrow(
			/posting/,
		);
		cfg.change_date = true;
		await expect(run({ op: "date", date: "2025-02-30" })).rejects.toThrow(
			/posting/,
		);
		await run({ op: "date", date: "2025-01-02" });
		await run({ op: "park", id: "one" });
		await run({ op: "resumeDraft", id: "one" });
		expect((await run({ op: "read" })).date).toBe("2025-01-02");
		await pay({ mode: "Till", paid: 158.4 });
		expect(disk.sales[0].invoice).toMatchObject({
			posting_date: "2025-01-02",
			_posa_offline_created_at: date.toISOString(),
		});
	});
	it("verifies coupon on pricing and again before committing the payment", async () => {
		const { run, cfg, cart, pay, disk } = terminal();
		cfg.terminal_version = 10;
		cart.lines[0].discount = 0;
		const offer = {
			name: "SAVE",
			code: "ABC",
			customer: "C",
			total: 160,
			amount: 16,
			coupon: "CPN",
		};
		disk.review = async () => ({ offer });
		await run({ op: "offer", coupon: "abc" });
		expect((await run({ op: "read" })).total).toBe(158.4);
		disk.review = async () => ({ offer: { ...offer, amount: 17 } });
		await expect(pay({ mode: "Till", paid: 158.4 })).rejects.toThrow(
			/changed/,
		);
		expect(disk.sales).toHaveLength(0);
		disk.review = async () => ({ offer });
		await pay({ mode: "Till", paid: 158.4 });
		expect(disk.sales[0].invoice.posa_coupons[0]).toMatchObject({
			applied: 1,
			coupon: "CPN",
		});
		expect(disk.sales[0].data.terminal_offer).toBe("SAVE");
	});
	it("requires a live supervisor and never restores approval from a draft", async () => {
		const { cfg, catalog, run, pay, disk } = terminal();
		cfg.terminal_version = 10;
		cfg.floor.action = "POS Supervisor Override";
		catalog.items[0]._buying_prices_by_uom = {
			Unit: { base_price_list_rate: 21 },
		};
		const tender = { mode: "Till", paid: 158.4 };
		expect((await run({ op: "read" })).approvalItems).toEqual(["01"]);
		await expect(pay(tender)).rejects.toThrow(/reason/);
		disk.review = async () => ({ supervisor: "other" });
		await expect(pay({ ...tender, reason: "review" })).rejects.toThrow(
			/supervisor/,
		);
		expect(disk.cart.reason).toBeUndefined();
		disk.review = async () => ({ supervisor: "U" });
		await pay({ ...tender, reason: "review" });
		expect(disk.sales[0].invoice.posa_below_cost_override).toBe(1);
		expect(
			disk.sales[0].receipt.posa_below_cost_override_reason,
		).toBeUndefined();
	});
	it("issues a credit note for a named split tender sale without paying out cash", async () => {
		const { disk, source, run, pay, meta } = terminal();
		await pay({
			tenders: [
				{ mode: "Till", amount: 100 },
				{ mode: "Wire", amount: 58.4 },
			],
		});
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
		const action = {
			op: "return",
			id: "one",
			quantities: [1],
			refund: 79.2,
			credit: true,
		};
		meta.profile.customer = "C";
		await expect(run(action)).rejects.toThrow(/Credit note/);
		meta.profile.customer = "Other";
		await run(action);
		expect(disk.sales[1].invoice).toMatchObject({
			is_pos: 0,
			payments: [],
			paid_amount: 0,
			outstanding_amount: -79.2,
		});
	});
	it("loads the offered product from SQLite pages and drops offers on edits", async () => {
		const { cfg, catalog, cart, disk, run } = terminal();
		cfg.terminal_version = 10;
		cfg.offers = [{ name: "Free" }];
		cfg.floor.enabled = false;
		cart.lines[0].discount = 0;
		catalog.items.push({
			item_code: "G",
			stock_uom: "Each",
			is_stock_item: 1,
		});
		catalog.stock.push({ item_code: "G", actual_qty: 1 });
		disk.review = async () => ({
			offer: {
				kind: "Give Product",
				name: "Free",
				amount: 0,
				gift: "G",
				count: 1,
				total: 160,
				customer: "C",
			},
		});
		await run({ op: "offer", name: "Free" });
		expect((await run({ op: "read" })).gifts[0]).toMatchObject({
			item_code: "G",
			qty: 1,
		});
		await run({ op: "edit", code: "01", qty: 1, uom: "Box", discount: 0 });
		expect((await run({ op: "read" })).gifts).toEqual([]);
	});
	it("matches batch and serial identity before returning a tracked line", async () => {
		const { source, run, disk, pay } = terminal();
		await pay({ mode: "Till", paid: 158.4 });
		const original = disk.sales[0];
		Object.assign(original.receipt.items[0], {
			batch_no: "B",
			serial_no: "S1\nS2",
		});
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
		const action = {
			op: "return",
			id: "one",
			quantities: [2],
			refund: 158.4,
		};
		await expect(run(action)).rejects.toThrow(/batch/);
		Object.assign(source.items[0], { batch_no: "B", serial_no: "S1\nS2" });
		await expect(
			run({ ...action, quantities: [1], refund: 79.2 }),
		).rejects.toThrow(/serial/);
		await run(action);
		expect(disk.sales[1].invoice.items[0].batch_no).toBe("B");
	});
	it("applies a prepared coupon offline and enforces the local redemption limit", async () => {
		const { cfg, run, pay, cart, disk } = terminal();
		cfg.terminal_version = 11;
		cart.lines[0].discount = 0;
		const key = await couponKey("salt", "SAVE");
		cfg.promotions = {
			rules: [
				{
					name: "Ten",
					offer: "Grand Total",
					apply_on: "Transaction",
					coupon_based: 1,
					discount_type: "Discount Percentage",
					discount_percentage: 10,
				},
			],
			salt: "salt",
			coupons: {
				[key]: { pos_offer: "Ten", maximum_use: 1, customer: "C" },
			},
		};
		await expect(run({ op: "offer", coupon: "wrong" })).rejects.toThrow(
			/unavailable/,
		);
		await run({ op: "offer", coupon: "save" });
		await pay({ mode: "Till", paid: 158.4 });
		expect(disk.sales[0].data.terminal_offer).toBe("Ten");
		await run({ op: "customer", customer: "C" });
		await run({ op: "add", code: "01", qty: 1 });
		await expect(run({ op: "offer", coupon: "SAVE" })).rejects.toThrow(
			/remaining/,
		);
	});
	it("uses an unlocked supervisor grant offline and queues a return within its window", async () => {
		const { cfg, catalog, run, pay, disk } = terminal();
		cfg.terminal_version = 11;
		cfg.floor.action = "POS Supervisor Override";
		cfg.return_days = 1;
		catalog.items[0]._buying_prices_by_uom = {
			Unit: { base_price_list_rate: 21 },
		};
		disk.supervisor = true;
		await pay({ mode: "Till", paid: 158.4, reason: "damaged packaging" });
		expect(disk.sales[0].data.terminal_supervisor).toBe(true);
		disk.sales[0].journal = { state: "submitted", erp: "S" };
		await run({
			op: "return",
			id: "one",
			quantities: [1],
			refund: 79.2,
			offline: true,
		});
		expect(disk.sales[1].data.terminal_return).toBe(true);
		expect(disk.sales[1].invoice.posa_below_cost_override).toBeUndefined();
	});

	it("locks a closed cashier shift, counts pending tenders and uploads only after reconciliation", async () => {
		const { cfg, run, pay, disk, meta } = terminal();
		cfg.terminal_version = 12;
		meta.profile.customer = "C";
		await expect(run({ op: "openShift", counts: [1, 2] })).rejects.toThrow(
			/Clear carts/,
		);
		await run({ op: "clearCart", id: "one" });
		await expect(run({ op: "openShift", counts: [1, -2] })).rejects.toThrow(
			/valid count/,
		);
		await run({ op: "openShift", counts: [50, 0] });
		await run({ op: "add", code: "01", qty: 1 });
		await pay({ mode: "Till", paid: 22 });
		const { shift } = await run({ op: "read" });
		expect(shift.balances[0].expected).toBe(72);
		await run({ op: "closeShift", id: shift.id, counts: [71, 0] });
		expect(disk.cart.shifts.last.balances[0].difference).toBe(-1);
		await expect(run({ op: "add", code: "01", qty: 1 })).rejects.toThrow(
			/Open a cashier/,
		);
		await expect(
			run({
				op: "cancel",
				id: disk.sales[0].invoice.posa_client_request_id,
			}),
		).rejects.toThrow(/unsent/);
		const calls: string[] = [];
		const upload = () =>
			uploadShift({
				read: () => ({ ...disk, change: () => {} }),
				check: () => {},
				meta,
				call: (method: string) => {
					calls.push(method);
					return method === "handover"
						? { profile: "Shop", state: "Native", csrf_token: "ok" }
						: { id: shift.id };
				},
			});
		await upload();
		expect(calls).toEqual([]);
		disk.sales[0].journal = { state: "submitted", erp: "SI" };
		await upload();
		expect(calls).toEqual(["handover", "shiftReport"]);
		expect(disk.cart.shifts.pending).toEqual([]);
		await run({ op: "openShift", counts: [0, 0] });
		expect((await run({ op: "read" })).shift.count).toBe(0);
	});
	it("queues the entire exchange offline and replays only via the paired exchange API", async () => {
		const { cfg, run, pay, disk, meta } = terminal();
		Object.assign(cfg, {
			terminal_version: 12,
			exchange: true,
			return_days: null,
		});
		meta.profile.customer = "C";
		await pay({ mode: "Till", paid: 158.4 });
		disk.sales[0].journal = { state: "submitted", erp: "S1" };
		await run({ op: "add", code: "01", qty: 8 });
		const state = await run({ op: "read" });
		await run({
			op: "exchange",
			offline: true,
			id: state.id,
			original: "one",
			mode: "Till",
			total: 176,
			date: state.date,
			difference: 17.6,
		});
		disk.lost = true;
		await run({ op: "finishExchange", id: state.id });
		expect(disk.cart).toBeNull();
		const sale = disk.sales[1];
		expect(sale.journal.state).toBe("pending");
		expect(sale.receipt.paid_amount).toBe(17.6);
		const calls: string[] = [];
		const retry = () =>
			deliver({
				sale,
				register: {
					claim: () => true,
					finish: (_id: string, _token: string, j: any) =>
						(sale.journal = j),
				},
				check: () => {},
				now: Date.now,
				meta,
				call: (name: string, req: any) => {
					calls.push(name);
					if (name === "handover")
						return {
							profile: "Shop",
							state: "Native",
							csrf_token: "ok",
						};
					expect(req.client_request_id).toBe(state.id);
					expect(req.return_invoice.posa_client_request_id).toBe(
						state.id + "-return",
					);
					if (disk.lost) throw Error("Interrupted");
					return {
						client_request_id: state.id,
						return_invoice: "R1",
						replacement_invoice: "SI2",
						reference: "E1",
					};
				},
			});
		await expect(retry()).rejects.toThrow(/Interrupted/);
		disk.lost = false;
		await retry();
		expect(sale.journal.completed.reference).toBe("E1");
		expect(calls).toEqual(["handover", "exchange", "handover", "exchange"]);
	});
	it("repeats a gift on eligible stock units after an offset and reserves it on payment", async () => {
		const { cfg, catalog, cart, run, pay, disk } = terminal();
		cfg.terminal_version = 12;
		cfg.floor.enabled = false;
		cart.lines[0].discount = 0;
		catalog.items.push({
			item_code: "G",
			stock_uom: "Each",
			is_stock_item: 1,
		});
		catalog.stock.push({ item_code: "G", actual_qty: 2 });
		cfg.promotions = {
			rules: [
				{
					name: "Gift",
					offer: "Give Product",
					apply_on: "Transaction",
					apply_type: "Item Code",
					apply_item_code: "G",
					given_qty: 1,
					is_recursive: 1,
					apply_recursion_over: 1,
					recurse_for: 3,
					round_free_qty: 1,
					coupon_based: 0,
				},
			],
		};
		cfg.offers = [{ name: "Gift" }];
		await run({ op: "offer", name: "Gift" });
		expect((await run({ op: "read" })).gifts[0].qty).toBe(2);
		await pay({ mode: "Till", paid: 176 });
		expect(disk.sales[0].invoice.items.at(-1).qty).toBe(2);
	});
	it("prices mixed item quantities once across UOMs and restores rates outside the bracket", () => {
		const { cfg, catalog, quote, cart } = terminal();
		cfg.terminal_version = 12;
		cart.lines[0].discount = 0;
		catalog.items.push({ ...catalog.items[0], item_code: "02" });
		catalog.stock.push({ item_code: "02", actual_qty: 10 });
		catalog.prices.push({ ...catalog.prices[1], item_code: "02" });
		cart.lines.push({ code: "02", uom: "Unit", qty: 2, discount: 0 });
		for (const code of ["01", "02"]) {
			catalog.rules.push({
				name: "Combo",
				rule_name: "Combo",
				slabs: [{ min_qty: 10, rate_or_discount: 10 }],
				apply_on: "Item Code",
				item_code: code,
				target_type: "item_code",
				target_value: code,
				mixed_conditions: 1,
				min_qty: 10,
				max_qty: 11,
				discount_percentage: 10,
				rate_or_discount_type: "Discount Percentage",
				rate_or_discount: 10,
			});
		}
		expect(quote().items.map((r: any) => r.rate)).toEqual([72, 18]);
		for (const rule of catalog.rules)
			rule.slabs.push({ min_qty: 11, rate_or_discount: 12 });
		cart.lines[1].qty = 3;
		expect(quote().items.map((r: any) => r.rate)).toEqual([70.4, 17.6]);
		cart.lines[1].qty = 1;
		expect(quote().items.map((r: any) => r.rate)).toEqual([80, 20]);
		cart.lines[1].qty = 4;
		expect(quote().items.map((r: any) => r.rate)).toEqual([80, 20]);
		catalog.items.forEach((item: any) => (item.brand = "Mix"));
		catalog.rules.splice(1);
		Object.assign(catalog.rules[0], {
			target_type: "brand",
			target_value: "Mix",
			apply_on: "Brand",
			item_code: undefined,
			brand: "Mix",
		});
		cart.lines[1].qty = 2;
		expect(quote().items.map((r: any) => r.rate)).toEqual([72, 18]);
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

it("accepts per-unit discounts at the selected UOM without bypassing the profile cap", async () => {
	const { run, disk } = terminal();
	const edit = { op: "edit", code: "01", qty: 2, uom: "Box", discount: 10 };
	await run({ ...edit, unitDiscount: 4 });
	expect(disk.cart.lines[0].discount).toBe(5);
	expect(disk.cart.lines[0].unitDiscount).toBeUndefined();
	expect((await run({ op: "read" })).items[0]).toMatchObject({
		rate: 76,
		discount_amount: 4,
		amount: 152,
	});
	await expect(run({ ...edit, unitDiscount: 16 })).rejects.toThrow(/limits/);
	await expect(run({ ...edit, unitDiscount: -1 })).rejects.toThrow(
		/discount/,
	);
	expect(disk.cart.lines[0].discount).toBe(5);
});

it("collects only the remainder after online loyalty verification and rejects a stale balance", async () => {
	const { pay, disk } = terminal();
	const request = {
		mode: "Till",
		paid: 148.4,
		redemption: { kind: "loyalty", points: 5, amount: 10 },
	};
	disk.reward = {
		program: "Rewards",
		customer: "C",
		currency: "PKR",
		factor: 2,
		points: 4,
	};
	await expect(pay(request)).rejects.toThrow(/balance changed/);
	disk.reward.points = 5;
	await pay(request);
	expect(disk.sales[0].receipt).toMatchObject({
		grand_total: 158.4,
		paid_amount: 148.4,
		loyalty_points: 5,
		loyalty_amount: 10,
		outstanding_amount: 0,
	});
});

it("rechecks gift card balance and excludes the code from receipts", async () => {
	const { pay, disk } = terminal();
	const request = {
		mode: "Till",
		paid: 138.4,
		redemption: { kind: "gift", amount: 20, code: "PRIVATE" },
	};
	disk.reward = { customer: "C", currency: "PKR", balance: 19 };
	await expect(pay(request)).rejects.toThrow(/gift card balance/);
	disk.reward.balance = 20;
	await pay(request);
	const sale = disk.sales[0];
	expect(sale.data.gift_card_redemptions).toEqual([
		{ amount: 20, gift_card_code: "PRIVATE" },
	]);
	expect(sale.receipt.giftCardAmount).toBe(20);
	expect(JSON.stringify(sale.receipt)).not.toContain("PRIVATE");
});

it("bills a pending customer using profile pricing after its queue row has synced", async () => {
	const { run, meta, disk, pay } = terminal();
	meta.profile.selling_price_list = "Retail";
	disk.customers = [
		{
			id: "id1",
			scope: JSON.stringify([meta.site, meta.user, "Co", "Shop", "U"]),
			fields: {
				customer_name: "Local",
				customer_group: "G",
				territory: "T",
			},
		},
	];
	await run({ op: "customer", customer: "local-id1" });
	disk.customers = [];
	const s = await run({ op: "read" });
	expect(s.localName).toBe("Local");
	expect(s.items[0].price_list_rate).toBe(200);
	await pay({ mode: "Till", paid: s.total });
	expect(disk.sales[0].data.terminal_customer.request_id).toBe("id1");
	expect(disk.sales[0].receipt.customer_name).toBe("Local");
});

it.each(["loyalty", "gift"])(
	"reserves %s from the last verified balance across offline sales",
	async (kind) => {
		const { pay, disk, run, catalog } = terminal();
		catalog.stock[0].actual_qty = 20;
		const redemption = { kind, points: 5, amount: 10, code: "CARD" };
		const offline = { ...redemption, offline: true };
		await expect(
			pay({ mode: "Till", paid: 148.4, redemption: offline }),
		).rejects.toThrow(/online/);
		disk.reward = {
			customer: "C",
			program: "Club",
			factor: 2,
			points: 10,
			balance: 20,
			currency: "PKR",
		};
		await pay({ mode: "Till", paid: 148.4, redemption });
		disk.reward = null;
		for (let i = 0; i < 2; i++) {
			await run({ op: "customer", customer: "C" });
			await run({ op: "add", code: "01", qty: 1 });
			const due = (await run({ op: "read" })).total - 10;
			const attempt = pay({
				mode: "Till",
				paid: due,
				redemption: offline,
			});
			if (i === 0) await attempt;
			else await expect(attempt).rejects.toThrow(/balance/);
		}
		expect(disk.sales).toHaveLength(2);
		expect(disk.sales[1].receipt.pendingReward).toBe(true);
	},
);

it.each(["gift", "loyalty"])(
	"settles the full invoice with %s without synthetic cash",
	async (kind) => {
		const { disk, pay, run } = terminal();
		disk.reward = {
			customer: "C",
			currency: "PKR",
			points: 2000,
			program: "Club",
			factor: 0.1,
			balance: 200,
		};
		const redemption = { kind, amount: 158.4, code: "CARD", points: 1584 };
		await pay({ redemption, tenders: [] });
		expect(disk.sales[0].invoice).toMatchObject({
			payments: [],
			outstanding_amount: 0,
			paid_amount: 0,
		});
		const s = await run({ op: "read" });
		expect(s.tenders).toEqual(
			kind === "gift"
				? [
						{
							mode: "Gift Card",
							currency: "PKR",
							pending: 158.4,
							submitted: 0,
						},
					]
				: [],
		);
	},
);
