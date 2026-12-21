import { describe, it, expect } from "vitest";
import { checkout } from "../src/offline/terminal/checkout";
import { fixture } from "./fixtures/terminalSale";
describe("cash sale", () => {
	it("previews SQLite stock units at the customer rate without editing the open cart", async () => {
		const { meta, catalog, cart, date } = fixture();
		meta.pages = Object.fromEntries(
			Object.keys(catalog).map((k) => [k, 1]),
		);
		const preview = (codes: string[]) =>
			checkout({
				current: { id: "g", meta },
				access: { user: "U", token: "grant" },
				store: {
					register: () => ({
						cart,
						sales: [
							{
								own: false,
								reservations: [
									{ item_code: "01", stock_qty: 2 },
								],
							},
						],
						revision: 1,
					}),
					page: (_: any, k: string) => ({ rows: catalog[k] }),
				},
				command: { op: "preview", codes },
				check: () => {},
				now: () => date.getTime(),
			});
		const before = JSON.stringify(cart);
		const result = await preview(["01", "missing"]);
		expect(result.list).toBe("Retail");
		expect(result.rows[0]).toEqual({ rate: 20, actual_qty: 7 });
		expect(result.rows[1].blocked).toMatch(/unavailable/);
		expect(JSON.stringify(cart)).toBe(before);
		await expect(preview(Array(31).fill("01"))).rejects.toThrow(
			/Invalid preview/,
		);
	});

	it("keeps a parked draft through another sale and rejects stale or conflicting restores", async () => {
		const { meta, catalog, cart, date } = fixture();
		meta.pages = Object.fromEntries(
			Object.keys(catalog).map((k) => [k, 1]),
		);
		meta.profile.customer = "C";
		let current: any = cart,
			revision = 1;
		const run = (command: any) =>
			checkout({
				current: { id: "g", meta },
				access: { user: "U", token: "grant" },
				store: {
					register: () => ({
						cart: structuredClone(current),
						sales: [],
						revision,
						change: (next: any) => {
							current = next;
							revision++;
						},
					}),
					page: (_: any, k: string) => ({ rows: catalog[k] }),
				},
				command: { revision, ...command },
				check: () => {},
				now: () => date.getTime(),
			});
		await run({ op: "park", id: "one" });
		expect(current.lines).toEqual([]);
		await run({ op: "add", code: "01", qty: 2 });
		await expect(run({ op: "resumeDraft", id: "one" })).rejects.toThrow(
			/current cart/,
		);
		const sale = await run({ op: "read" });
		expect(sale.items[0].qty).toBe(2);
		expect(sale.id).not.toBe("one");
		await run({
			op: "pay",
			date: sale.date,
			id: sale.id,
			generation: "g",
			total: sale.total,
			paid: sale.total,
			mode: "Till",
		});
		expect(current.parked[0].id).toBe("one");
		await expect(
			run({ op: "resumeDraft", revision: 1, id: "one" }),
		).rejects.toThrow(/Cart changed/);
		await run({ op: "resumeDraft", id: "one" });
		expect(current).toEqual(cart);
		await run({ op: "clearCart", id: "one" });
		expect(current).toBeNull();
	});
	it("uses the shared line rule and blocks stacking or locked items", () => {
		const { run, catalog, cart } = fixture();
		catalog.rules.push({
			name: "promo",
			target_type: "item_code",
			target_value: "01",
			rate_or_discount_type: "Discount Percentage",
			rate_or_discount: 10,
		});
		expect(run).toThrow(/disabled/);
		cart.lines[0].discount = 0;
		expect(run().invoice.items[0].rate).toBe(72);
		catalog.items[0].retailmind_locked_for_sale = 1;
		expect(run).toThrow(/unavailable/);
	});
	it("rejects credit-only accounts, special taxes and missing PIN", async () => {
		const { run, catalog, meta } = fixture();
		catalog.payments[0].mapping.Till.account_type = "Bank";
		expect(run).toThrow(/cash account/);
		meta.bootstrap.checkout.taxes[0].charge_type = "Actual";
		expect(run).toThrow(/tax template/);
		await expect(
			checkout({ current: { meta }, access: {} }),
		).rejects.toThrow(/PIN/);
	});

	it("uses customer list, dates, UOM, discount, net tax and site day", () => {
		const { run, meta } = fixture();
		expect(run().invoice).toMatchObject({
			selling_price_list: "Retail",
			posting_date: "2026-01-02",
			total: 144,
			grand_total: 158.4,
			items: [{ qty: 2, stock_qty: 8, discount_amount: 8, rate: 72 }],
		});
		meta.bootstrap.tax_inclusive = 1;
		expect(run().invoice).toMatchObject({
			grand_total: 144,
			net_total: 130.91,
			total_taxes_and_charges: 13.09,
		});
	});
	it("checks reservations across cashiers, discount caps and blocked policy", () => {
		const { run, meta, reserved, cart } = fixture();
		reserved.set("01", 2);
		expect(run).toThrow(/stock/);
		reserved.clear();
		cart.lines[0].discount = 16;
		expect(run).toThrow(/approved/);
		meta.profile.posa_enable_below_cost_guard = 1;
		expect(run).toThrow(/web/);
	});
	it("protects payment, capture identity, token and receipt", async () => {
		const { meta, catalog, cart, date } = fixture();
		meta.pages = Object.fromEntries(
			Object.keys(catalog).map((k) => [k, 1]),
		);
		let record: any;
		const pay = (paid: number) =>
			checkout({
				current: { id: "g", meta },
				access: { user: "U", token: "grant" },
				store: {
					register: () => ({
						cart,
						sales: [],
						revision: 1,
						change: (_: any, id: string, s: any) => {
							record = s;
						},
					}),
					page: (_: any, k: string) => ({ rows: catalog[k] }),
				},
				command: {
					op: "pay",
					date: "2026-01-02",
					id: "one",
					generation: "g",
					total: 158.4,
					paid,
					mode: "Till",
					revision: 1,
				},
				check: () => {},
				now: () => date.getTime(),
			});
		await expect(pay(0)).rejects.toThrow(/exact/);
		expect(record).toBeUndefined();
		await pay(158.4);
		expect(record.invoice._posa_offline_cashier_token).toBe("grant");
		expect(record.receipt._posa_offline_cashier_token).toBeUndefined();
		expect(record.data.idempotency_key).toBe("one");
		expect(record.reservations[0].stock_qty).toBe(8);
	});
});
