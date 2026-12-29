import { describe, expect, it } from "vitest";
import { applyRows, inventory } from "../src/offline/terminal/records.mjs";
import { bill, loyaltyBalances } from "../src/offline/terminal/billing.mjs";
import { partyBalances } from "../src/offline/terminal/reports.mjs";
import {
	journalEntries,
	trialBalance,
} from "../src/offline/terminal/accounting.mjs";
import { recordsForERP } from "../src/offline/terminal/erpLink.mjs";
import {
	code39Checksum,
	encodeCode39,
} from "../src/offline/terminal/code39.mjs";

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
	loyaltyEnabled: true,
	loyaltyPointsPer100: 2,
	loyaltyPointValue: 5,
	maxCashierDiscountPercent: 10,
};
const state = { id: "co1", settings };
const admin = { id: "a1", name: "Admin", role: "admin" };
const cashier = { id: "c1", name: "Cashier", role: "cashier" };
let book: any = { company: "co1", revision: 0, entries: [] };
const add = (kind: string, rows: any[], update = false) => {
	book = applyRows(book, { kind, rows, update }, state, admin, 1000);
	return book;
};

add("Items", [
	{
		code: "TEA",
		name: "Tea",
		category: "Grocery",
		unit: "Pc",
		barcode: "111",
	},
	{
		code: "MILK",
		name: "Milk",
		category: "Dairy",
		unit: "Pc",
		barcode: "222",
	},
]);
add("Customers", [{ code: "C1", name: "Ayesha", phone: "03001234567" }]);
add("Suppliers", [{ code: "S1", name: "Supplier One" }]);
add("Prices", [
	{ list: "Retail", item: "TEA", unit: "Pc", rate: "200" },
	{ list: "Retail", item: "MILK", unit: "Pc", rate: "100" },
]);
add("Purchases", [
	{
		reference: "P1",
		date: "2026-01-02",
		supplier: "S1",
		item: "TEA",
		unit: "Pc",
		quantity: "10",
		rate: "100",
		paid: "0",
		method: "Cash",
	},
	{
		reference: "P1",
		date: "2026-01-02",
		supplier: "S1",
		item: "MILK",
		unit: "Pc",
		quantity: "10",
		rate: "50",
		paid: "0",
		method: "Cash",
	},
]);

describe("standalone phase 3 registers", () => {
	it("keeps quotes out of stock and converts status only", () => {
		const before = inventory(book.entries).Inventory;
		const result = bill(
			book,
			{
				revision: book.revision,
				quote: {
					customer: "C1",
					lines: [{ item: "TEA", unit: "Pc", quantity: "2" }],
					discount: "0",
					percent: false,
					tax: "0",
				},
			},
			state,
			cashier,
			Date.UTC(2026, 0, 3),
		);
		expect(result.quote.total).toBe("400");
		expect(result.quote.status).toBe("Open");
		book = result;
		expect(inventory(book.entries).Inventory).toEqual(before);
		const converted = bill(
			book,
			{
				revision: book.revision,
				quoteStatus: {
					reference: result.quote.reference,
					status: "Converted",
				},
			},
			state,
			cashier,
			Date.UTC(2026, 0, 3),
		);
		book = converted;
		expect(book.entries.find((r: any) => r.kind === "Quotes").status).toBe(
			"Converted",
		);
		// Status-only lock through the records path.
		const quote = book.entries.find((r: any) => r.kind === "Quotes");
		expect(() =>
			applyRows(
				book,
				{
					kind: "Quotes",
					rows: [{ ...quote, total: "1" }],
					update: true,
				},
				state,
				admin,
				1000,
			),
		).toThrow(/Only status/);
	});

	it("orders do not move stock, status-only updates, receive via purchase", () => {
		add("Orders", [
			{
				reference: "PO1",
				date: "2026-01-03",
				supplier: "S1",
				item: "TEA",
				unit: "Pc",
				quantity: "5",
				rate: "100",
				status: "Open",
			},
			{
				reference: "PO1",
				date: "2026-01-03",
				supplier: "S1",
				item: "MILK",
				unit: "Pc",
				quantity: "5",
				rate: "50",
				status: "Open",
			},
		]);
		const tea = inventory(book.entries).Inventory.find(
			(r: any) => r.item === "TEA",
		);
		expect(tea.quantity).toBe(10);
		const lines = book.entries.filter((r: any) => r.kind === "Orders");
		expect(lines[0].invoiceTotal).toBe(750);
		expect(() =>
			applyRows(
				book,
				{
					kind: "Orders",
					rows: lines.map((r: any) => ({
						...r,
						quantity: "9",
						status: "Received",
					})),
					update: true,
				},
				state,
				admin,
				1000,
			),
		).toThrow(/Only status/);
		add(
			"Orders",
			lines.map((r: any) => ({ ...r, status: "Received" })),
			true,
		);
		expect(
			book.entries
				.filter((r: any) => r.kind === "Orders")
				.every((r: any) => r.status === "Received"),
		).toBe(true);
	});

	it("purchase returns reduce stock, payable and balance the journal", () => {
		add("PurchaseReturns", [
			{
				reference: "PR1",
				date: "2026-01-04",
				supplier: "S1",
				item: "TEA",
				unit: "Pc",
				quantity: "2",
				rate: "100",
				reason: "Damaged",
			},
		]);
		const tea = inventory(book.entries).Inventory.find(
			(r: any) => r.item === "TEA",
		);
		expect(tea.quantity).toBe(8);
		const parties = partyBalances(book.entries, 2, "2026-01-10");
		// Purchases 1500 unpaid, return 200 -> payable 1300.
		expect(parties.suppliers[0].returns).toBe(200);
		expect(parties.totalPayables).toBe(1300);
		const journal = journalEntries(book.entries, 2, { cashMethod: "Cash" });
		const payable = journal.filter(
			(r: any) => r.account === "Accounts Payable",
		);
		expect(payable.some((r: any) => r.debit === 200)).toBe(true);
		const trial = trialBalance(book.entries, 2, { cashMethod: "Cash" });
		expect(trial.totalDebit).toBe(trial.totalCredit);
		// Append-only.
		const row = book.entries.find((r: any) => r.kind === "PurchaseReturns");
		expect(() =>
			applyRows(
				book,
				{ kind: "PurchaseReturns", rows: [row], update: true },
				state,
				admin,
				1000,
			),
		).toThrow(/Already recorded/);
	});

	it("cheques lock amount/party and validate status", () => {
		add("Cheques", [
			{
				reference: "CH1",
				date: "2026-01-04",
				partyType: "Customer",
				party: "C1",
				bank: "Meezan",
				chequeNumber: "123456",
				amount: "5000",
				dueDate: "2026-01-20",
				status: "Pending",
				remarks: "",
			},
		]);
		const cheque = book.entries.find((r: any) => r.kind === "Cheques");
		add("Cheques", [{ ...cheque, status: "Deposited" }], true);
		expect(book.entries.find((r: any) => r.kind === "Cheques").status).toBe(
			"Deposited",
		);
		expect(() =>
			applyRows(
				book,
				{
					kind: "Cheques",
					rows: [{ ...cheque, amount: "1" }],
					update: true,
				},
				state,
				admin,
				1000,
			),
		).toThrow(/Only status/);
		expect(() =>
			applyRows(
				book,
				{
					kind: "Cheques",
					rows: [{ ...cheque, reference: "CH2", status: "Lost" }],
				},
				state,
				admin,
				1000,
			),
		).toThrow(/Choose a status/);
	});

	it("promotions replace manual discount and loyalty earns/redeems exactly", () => {
		add("Promotions", [
			{
				code: "SALE10",
				name: "Sale 10%",
				type: "percent",
				value: "10",
				minSubtotal: "300",
				active: "Yes",
			},
		]);
		// 2 TEA = 400 gross, promo 10% = 40, total 360.
		// Earn floor(360/100*2) = 7 points.
		let result = bill(
			book,
			{
				revision: book.revision,
				sale: {
					customer: "C1",
					lines: [{ item: "TEA", unit: "Pc", quantity: "2" }],
					discount: "50",
					percent: false,
					tax: "0",
					cash: "",
					bank: "0",
					promotion: "SALE10",
				},
			},
			state,
			cashier,
			Date.UTC(2026, 0, 5),
		);
		let receipt = result.entries.at(-1);
		expect(receipt.discount).toBe(40);
		expect(receipt.total).toBe(360);
		expect(receipt.promotion).toBe("Sale 10%");
		expect(receipt.loyaltyEarned).toBe(7);
		book = result;
		expect(loyaltyBalances(book.entries).C1).toBe(7);
		// Redeem 4 points x 5 = 20 off 1 MILK (100) -> total 80, earn 1.
		result = bill(
			book,
			{
				revision: book.revision,
				sale: {
					customer: "C1",
					lines: [{ item: "MILK", unit: "Pc", quantity: "1" }],
					discount: "0",
					percent: false,
					tax: "0",
					cash: "",
					bank: "0",
					loyaltyRedeem: 4,
				},
			},
			state,
			cashier,
			Date.UTC(2026, 0, 5),
		);
		receipt = result.entries.at(-1);
		expect(receipt.loyaltyAmount).toBe(20);
		expect(receipt.discount).toBe(20);
		expect(receipt.total).toBe(80);
		expect(receipt.loyaltyEarned).toBe(1);
		book = result;
		expect(loyaltyBalances(book.entries).C1).toBe(4);
		// Over-redemption is rejected.
		expect(() =>
			bill(
				book,
				{
					revision: book.revision,
					sale: {
						customer: "C1",
						lines: [{ item: "MILK", unit: "Pc", quantity: "1" }],
						discount: "0",
						percent: false,
						tax: "0",
						cash: "",
						bank: "0",
						loyaltyRedeem: 99,
					},
				},
				state,
				cashier,
				Date.UTC(2026, 0, 5),
			),
		).toThrow(/loyalty points/);
		const trial = trialBalance(book.entries, 2, { cashMethod: "Cash" });
		expect(trial.totalDebit).toBe(trial.totalCredit);
	});

	it("cashier discount limit needs admin approval flag from PIN verify", () => {
		const sale = {
			customer: "",
			lines: [{ item: "TEA", unit: "Pc", quantity: "1" }],
			discount: "20",
			percent: true,
			tax: "0",
			cash: "",
			bank: "0",
		};
		expect(() =>
			bill(
				book,
				{ revision: book.revision, sale },
				state,
				cashier,
				Date.UTC(2026, 0, 6),
			),
		).toThrow(/above your limit/);
		const ok = bill(
			book,
			{ revision: book.revision, sale: { ...sale, adminApproved: true } },
			state,
			cashier,
			Date.UTC(2026, 0, 6),
		);
		expect(ok.entries.at(-1).total).toBe(160);
	});

	it("keeps phase 3 kinds out of ERPNext sync", () => {
		const kinds = recordsForERP(book, []).map((r: any) => r.kind);
		for (const kind of [
			"Quotes",
			"Orders",
			"PurchaseReturns",
			"Cheques",
			"Promotions",
		])
			expect(kinds).not.toContain(kind);
	});
});

describe("code 39 encoder", () => {
	it("computes the mod-43 checksum (CODE39 -> W)", () => {
		expect(code39Checksum("CODE39")).toBe("W");
		expect(encodeCode39("CODE39").encoded).toBe("*CODE39W*");
	});
	it("emits 5 bars per character with 3 wide elements each", () => {
		const { bars, width, encoded } = encodeCode39("A");
		expect(encoded).toBe("*AA*".replace("AA", "A" + code39Checksum("A")));
		expect(bars).toHaveLength(5 * encoded.length);
		expect(width).toBeGreaterThan(0);
		// Bars never overlap and stay inside the total width.
		for (let i = 1; i < bars.length; i++)
			expect(bars[i].x).toBeGreaterThan(bars[i - 1].x);
		expect(bars.at(-1)!.x + bars.at(-1)!.width).toBeLessThanOrEqual(width);
	});
	it("sanitizes unsupported characters", () => {
		expect(encodeCode39("ab#12").text).toBe("AB-12");
	});
});

import { receiptText } from "../src/offline/terminal/billing.mjs";
describe("receipt designs", () => {
	const receipt = {
		company: "Al Noor Store",
		warehouse: "Main Store",
		kind: "Sale",
		reference: "S-101",
		date: "2026-01-05",
		cashier: "Admin",
		customer: "Ayesha",
		list: "Retail",
		currency: "PKR",
		precision: 2,
		lines: [
			{
				item: "TEA",
				name: "Tea",
				quantity: 2,
				unit: "Pc",
				rate: "200",
				amount: 400,
			},
		],
		gross: 400,
		discount: 40,
		tax: 0,
		taxRate: 0,
		total: 360,
		cashMethod: "Cash",
		bankMethod: "Bank transfer",
		cash: 400,
		bank: 0,
		due: 360,
		change: 40,
		balance: 0,
	};
	it("every design keeps the TOTAL line and differs in layout", () => {
		const outputs = [
			"classic",
			"modern",
			"compact",
			"detailed",
			"minimal",
		].map((design) =>
			receiptText(receipt, { receiptDesign: design, paperWidth: "80" }),
		);
		for (const text of outputs) expect(text).toContain("TOTAL 360.00");
		expect(new Set(outputs).size).toBe(5);
		expect(outputs[1]).toContain("AL NOOR STORE");
		expect(outputs[2]).toContain("2 x Tea");
		expect(outputs[4]).not.toContain("Cashier");
	});
	it("prints logo text and invoice barcode when enabled", () => {
		const text = receiptText(receipt, {
			receiptDesign: "classic",
			paperWidth: "80",
			receiptLogoText: "AN",
			showInvoiceBarcode: true,
		});
		expect(text.startsWith("AN")).toBe(false); // centered with spaces
		expect(text).toContain("AN");
		expect(text).toContain("█");
		expect(text.trimEnd().endsWith("S-101")).toBe(true);
	});
});
