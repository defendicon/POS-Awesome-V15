import { describe, expect, it } from "vitest";
import { seedSampleData } from "../src/offline/terminal/sampleData.mjs";
import { inventory } from "../src/offline/terminal/records.mjs";
import { summary, customerBalances } from "../src/offline/terminal/billing.mjs";
import {
	trialBalance,
	balanceSheet,
} from "../src/offline/terminal/accounting.mjs";
import { partyBalances, dailySales } from "../src/offline/terminal/reports.mjs";

const settings = {
	company: "Test Store",
	warehouse: "Main Store",
	priceList: "Retail",
	customer: "Walk-In",
	currency: "PKR",
	precision: 2,
	timezone: "Asia/Karachi",
	cash: "Cash",
	bank: "Bank transfer",
	allowNegativeStock: false,
	invoicePrefix: "S",
	defaultTaxRate: 0,
	loyaltyEnabled: false,
	maxCashierDiscountPercent: 100,
	requireShift: true,
};
const state = { id: "co1", settings };
const admin = { id: "a1", name: "Admin", role: "admin" };
const now = Date.parse("2026-12-29T10:00:00+05:00");
const seed = (entries: any[] = [], revision = 0) =>
	seedSampleData({ company: "co1", revision, entries }, state, admin, now);

describe("standalone sample data", () => {
	const result = seed();
	const entries = result.entries;

	it("seeds a full demo store in one revision step", () => {
		expect(result.revision).toBe(1);
		expect(result.counts.Items).toBe(24);
		expect(result.counts.Customers).toBe(8);
		expect(result.counts.Suppliers).toBe(5);
		expect(result.counts.Expenses).toBe(8);
		expect(result.counts.Sale).toBeGreaterThanOrEqual(25);
		expect(result.counts.Sale).toBeLessThanOrEqual(45);
		expect(result.counts.Return).toBe(2);
		expect(result.counts.Cheques).toBe(3);
		expect(result.counts.Quotes).toBe(2);
		expect(result.counts.Promotions).toBe(2);
		// Phase 4 registers: every module page has demo content.
		expect(result.counts.Warehouses).toBe(1);
		expect(result.counts.Transfers).toBe(1);
		expect(result.counts.Employees).toBe(2);
		expect(result.counts.Attendance).toBe(6);
		expect(result.counts.Assets).toBe(1);
		expect(result.counts.Budgets).toBe(2);
		expect(result.counts.GiftCards).toBe(1);
		expect(result.counts.Delivery).toBe(1);
		expect(result.counts.JobCards).toBe(1);
		expect(result.counts.RentalItems).toBe(1);
		expect(result.counts.Rentals).toBe(1);
		expect(result.counts.Recurring).toBe(1);
		const batches = entries.filter((r: any) => r.batch);
		expect(batches.map((r: any) => r.batch).sort()).toEqual([
			"DEMO-B1",
			"DEMO-B2",
		]);
		expect(result.total).toBe(entries.length);
	});

	it("spreads sales over the past 14 days including today", () => {
		const sales = entries.filter((r: any) => r.kind === "Sale");
		const dates = [...new Set(sales.map((r: any) => r.date))].sort();
		expect(dates[0]).toBe("2026-12-16");
		expect(dates.at(-1)).toBe("2026-12-29");
		expect(sales.filter((r: any) => r.date === "2026-12-29").length).toBe(
			4,
		);
		const week = dailySales(entries, 2, 7, "2026-12-29");
		expect(week.filter((d: any) => d.net > 0).length).toBe(7);
	});

	it("keeps stock non-negative with low-stock alerts present", () => {
		const stock = inventory(entries).Inventory;
		expect(stock.every((row: any) => row.quantity >= 0)).toBe(true);
		expect(
			stock.some(
				(row: any) => row.item === "DEMO-YOGURT" && row.quantity <= 12,
			),
		).toBe(true);
	});

	it("produces live summary, khata and party balances", () => {
		const totals = summary(entries, 2).totals;
		expect(totals["Sales"]).toBeGreaterThan(0);
		expect(totals["Expenses"]).toBe(143850);
		expect(totals["Credit sales (udhaar)"]).toBeGreaterThan(0);
		const balances = customerBalances(entries, 2);
		// Opening 4500 - 2000 part payment.
		expect(balances["DEMO-C03"]).toBe(2500);
		// Opening 12000, cheque is register-only until paid.
		expect(balances["DEMO-C05"]).toBe(12000);
		expect(balances["DEMO-C02"]).toBeGreaterThan(0);
		const parties = partyBalances(entries, 2, "2026-12-29");
		const supplierTotal = parties.suppliers.reduce(
			(sum: number, row: any) => sum + row.balance,
			0,
		);
		expect(supplierTotal).toBeGreaterThan(0);
	});

	it("balances the trial balance and balance sheet", () => {
		const tb = trialBalance(entries, 2);
		expect(tb.totalDebit).toBe(tb.totalCredit);
		expect(tb.totalDebit).toBeGreaterThan(0);
		const bs = balanceSheet(entries, 2);
		expect(bs.totalAssets).toBeCloseTo(
			bs.totalLiabilities + bs.totalEquity,
			2,
		);
	});

	it("refuses a second load instead of duplicating", () => {
		expect(() => seed(entries, 1)).toThrow(/already in this store/);
	});

	it("keeps existing user records untouched", () => {
		const mine = {
			kind: "Items",
			code: "MY-ITEM",
			name: "My Item",
			category: "Grocery",
			unit: "Each",
			barcode: "1234567890123",
			reorderLevel: "",
			brand: "",
			by: "a1",
			created: 1,
		};
		const seeded = seed([mine], 7);
		expect(seeded.revision).toBe(8);
		expect(seeded.entries[0]).toEqual(mine);
		expect(seeded.counts.Items).toBe(24);
	});
});

import { standalone } from "../src/offline/terminal/standalone.mjs";

describe("erase store and start fresh", () => {
	it("wipes workspace and book, then setup works again", async () => {
		let workspace: any = null;
		let book: any = { revision: 0, entries: [] };
		let seq = 0;
		const host = {
			load: async () => workspace,
			save: async (expected: number, value: any) => {
				workspace = {
					tag: "standalone-v1",
					revision: expected + 1,
					value,
				};
			},
			readBook: async () => book,
			writeBook: async (next: any) => {
				book = next;
			},
			eraseAll: async () => {
				workspace = null;
				book = { revision: 0, entries: [] };
			},
			createPin: async (pin: string) => ({ salt: "s", hash: pin }),
			verifyPin: async (pin: string, record: any) => record.hash === pin,
			generate: () => "id-" + ++seq,
			now: () => now,
		};
		const local = standalone(host as any);
		const setup = {
			op: "setup",
			name: "Felinto",
			pin: "123456",
			settings,
		};
		const view: any = await local.run(setup);
		expect(view.account.role).toBe("admin");
		const seeded: any = await local.run({ op: "sampleData" });
		expect(seeded.counts.Items).toBe(24);
		expect(book.entries.length).toBeGreaterThan(100);

		// Cashier cannot erase.
		await local.run({ op: "add", name: "Cashier", pin: "654321" });
		local.lock();
		const users: any = await local.run({ op: "status" });
		const cashier = users.users.find((u: any) => u.role === "cashier");
		await local.run({ op: "unlock", id: cashier.id, pin: "654321" });
		await expect(
			local.run({
				op: "eraseStore",
				companyName: settings.company,
				pin: "123456",
			}),
		).rejects.toThrow(/Administrator/);
		local.lock();
		const boss = users.users.find((u: any) => u.role === "admin");
		await local.run({ op: "unlock", id: boss.id, pin: "123456" });

		// Wrong company name and wrong PIN are refused, data intact.
		await expect(
			local.run({ op: "eraseStore", companyName: "Nope", pin: "123456" }),
		).rejects.toThrow(/company name/);
		await expect(
			local.run({
				op: "eraseStore",
				companyName: settings.company,
				pin: "000000",
			}),
		).rejects.toThrow(/Incorrect admin PIN/);
		expect(book.entries.length).toBeGreaterThan(100);

		const erased: any = await local.run({
			op: "eraseStore",
			companyName: settings.company,
			pin: "123456",
		});
		expect(erased.erased).toBe(true);
		const status: any = await local.run({ op: "status" });
		expect(status.configured).toBe(false);
		expect(book.entries).toEqual([]);

		const again: any = await local.run(setup);
		expect(again.account.role).toBe("admin");
	});
});
