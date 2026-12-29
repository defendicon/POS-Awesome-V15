import { describe, expect, it } from "vitest";
import {
	accountBalances,
	auditTrail,
	balanceSheet,
	cashBook,
	chartOfAccounts,
	journalEntries,
	journalProfitAndLoss,
	ledger,
	methodAccount,
	trialBalance,
} from "../src/offline/terminal/accounting.mjs";
import { profitAndLoss } from "../src/offline/terminal/reports.mjs";

// Hand-computed fixture book (precision 2).
// Tea costs 100/unit ex-tax: bought 10 @ 118 incl. 180 input tax.
// Opening stock 10, purchase 10, sold 3, returned 1, adjusted out 1
// leaves 17 units, so Inventory must be 1700.
const precision = 2;
const options = { cashMethod: "Cash", bankMethod: "Bank transfer" };
const at = (day: number) => Date.UTC(2026, 0, day);
const entries = [
	{
		kind: "Customers",
		code: "C1",
		name: "Ayesha",
		openingBalance: "1000",
		by: "admin",
		created: at(1),
	},
	{
		kind: "Suppliers",
		code: "S1",
		name: "Supplier One",
		openingBalance: "500",
		by: "admin",
		created: at(1),
	},
	{
		kind: "Accounts",
		code: "1500",
		name: "Delivery Bike",
		type: "Asset",
		group: "Fixed Assets",
		openingBalance: "5000",
		by: "admin",
		created: at(1),
	},
	{
		kind: "Items",
		code: "TEA",
		name: "Tea",
		unit: "Pc",
		by: "admin",
		created: at(1),
	},
	{
		kind: "Opening",
		reference: "O1",
		date: "2026-01-02",
		item: "TEA",
		unit: "Pc",
		quantity: "10",
		received: 10,
		by: "admin",
		created: at(2),
	},
	{
		kind: "Purchases",
		reference: "P1",
		date: "2026-01-03",
		supplier: "S1",
		item: "TEA",
		unit: "Pc",
		quantity: "10",
		rate: "118",
		paid: "680",
		method: "Bank transfer",
		tax: "180",
		received: 10,
		total: 1180,
		invoiceTotal: 1180,
		outstanding: 500,
		by: "admin",
		created: at(3),
	},
	{
		kind: "Sale",
		reference: "S-1",
		date: "2026-01-04",
		customer: "Ayesha",
		customerCode: "C1",
		gross: 600,
		discount: 60,
		tax: 54,
		total: 594,
		bank: 200,
		due: 394,
		cash: 300,
		balance: 94,
		change: 0,
		cashMethod: "Cash",
		bankMethod: "Bank transfer",
		lines: [
			{
				item: "TEA",
				name: "Tea",
				unit: "Pc",
				quantity: 3,
				received: 3,
				rate: "200",
				amount: 600,
			},
		],
		by: "cashier1",
		cashier: "Bilal",
		created: at(4),
	},
	{
		kind: "Return",
		reference: "R-1",
		original: "S-1",
		date: "2026-01-05",
		customer: "Ayesha",
		customerCode: "C1",
		gross: 200,
		discount: 20,
		tax: 18,
		total: 198,
		bank: 0,
		due: 198,
		cash: 198,
		balance: 0,
		cashMethod: "Cash",
		bankMethod: "Bank transfer",
		lines: [
			{
				item: "TEA",
				name: "Tea",
				unit: "Pc",
				quantity: 1,
				received: 1,
				rate: "200",
				amount: 200,
			},
		],
		by: "admin",
		cashier: "Admin",
		created: at(5),
	},
	{
		kind: "Payments",
		reference: "PAY1",
		date: "2026-01-06",
		partyType: "Customer",
		party: "C1",
		amount: "500",
		method: "Cash",
		remarks: "",
		by: "cashier1",
		created: at(6),
	},
	{
		kind: "Payments",
		reference: "PAY2",
		date: "2026-01-06",
		partyType: "Supplier",
		party: "S1",
		amount: "300",
		method: "Bank transfer",
		remarks: "",
		by: "admin",
		created: at(6),
	},
	{
		kind: "Expenses",
		reference: "E1",
		date: "2026-01-07",
		account: "Rent",
		amount: "400",
		method: "Cash",
		remarks: "Shop rent",
		by: "admin",
		created: at(7),
	},
	{
		kind: "Adjustments",
		reference: "ADJ1",
		date: "2026-01-08",
		item: "TEA",
		unit: "Pc",
		direction: "Out",
		quantity: "1",
		received: 1,
		reason: "Damaged",
		by: "admin",
		created: at(8),
	},
	{
		kind: "Journals",
		reference: "JV1",
		date: "2026-01-09",
		debitAccount: "Drawings",
		creditAccount: "Cash in Hand",
		amount: "250",
		narration: "Owner cash",
		by: "admin",
		created: at(9),
	},
	{
		kind: "Journals",
		reference: "JV2",
		date: "2026-01-09",
		debitAccount: "Bank",
		creditAccount: "Capital",
		amount: "2000",
		narration: "Capital introduced",
		by: "admin",
		created: at(9),
	},
];

const balanceOf = (name: string) =>
	accountBalances(entries, precision, options).find(
		(r: any) => r.name === name,
	)?.balance;

describe("standalone derived accounting", () => {
	it("maps payment methods to cash, bank and wallet accounts", () => {
		expect(methodAccount("Cash", options)).toBe("Cash in Hand");
		expect(methodAccount("Bank transfer", options)).toBe("Bank");
		expect(methodAccount("JazzCash", options)).toBe("Mobile Wallet");
		expect(methodAccount("Easypaisa", options)).toBe("Mobile Wallet");
		expect(methodAccount("Card", options)).toBe("Bank");
	});

	it("builds the chart from seeded, custom and expense accounts", () => {
		const chart = chartOfAccounts(entries);
		expect(chart.find((a: any) => a.name === "Cash in Hand")?.seeded).toBe(
			true,
		);
		expect(
			chart.find((a: any) => a.name === "Delivery Bike"),
		).toMatchObject({
			code: "1500",
			type: "Asset",
			group: "Fixed Assets",
			seeded: false,
		});
		expect(chart.find((a: any) => a.name === "Rent")).toMatchObject({
			type: "Expense",
			seeded: false,
		});
	});

	it("derives a balanced day book", () => {
		const journal = journalEntries(entries, precision, options);
		const debit = journal.reduce((sum: number, r: any) => sum + r.debit, 0);
		const credit = journal.reduce(
			(sum: number, r: any) => sum + r.credit,
			0,
		);
		expect(debit).toBe(credit);
		expect(debit).toBeGreaterThan(0);
		// Date order, opening balances first.
		expect(journal[0].date).toBe("2026-01-01");
		const ranged = journalEntries(
			entries,
			precision,
			options,
			"2026-01-04",
			"2026-01-04",
		);
		expect(ranged.every((r: any) => r.date === "2026-01-04")).toBe(true);
		expect(
			ranged.find((r: any) => r.account === "Accounts Receivable")?.debit,
		).toBe(94);
	});

	it("computes hand-checked account balances", () => {
		expect(balanceOf("Cash in Hand")).toBe(-48);
		expect(balanceOf("Bank")).toBe(1220);
		expect(balanceOf("Accounts Receivable")).toBe(594);
		expect(balanceOf("Input Tax Receivable")).toBe(180);
		expect(balanceOf("Inventory")).toBe(1700);
		expect(balanceOf("Delivery Bike")).toBe(5000);
		expect(balanceOf("Accounts Payable")).toBe(-700);
		expect(balanceOf("Tax Payable")).toBe(-36);
		expect(balanceOf("Sales")).toBe(-600);
		expect(balanceOf("Sales Returns")).toBe(200);
		expect(balanceOf("Cost of Goods Sold")).toBe(200);
		expect(balanceOf("Opening Balance Equity")).toBe(-6500);
	});

	it("balances the trial balance", () => {
		const tb = trialBalance(entries, precision, options);
		expect(tb.balanced).toBe(true);
		expect(tb.totalDebit).toBe(9884);
		expect(tb.totalCredit).toBe(9884);
	});

	it("balances the balance sheet with retained profit in equity", () => {
		const sheet = balanceSheet(entries, precision, options);
		expect(sheet.totalAssets).toBe(8646);
		expect(sheet.totalLiabilities).toBe(736);
		expect(sheet.retainedProfit).toBe(-340);
		expect(sheet.totalEquity).toBe(7910);
		expect(sheet.totalLiabilitiesEquity).toBe(8646);
		expect(sheet.balanced).toBe(true);
	});

	it("journal P&L matches the Phase 1 report apart from stock adjustments", () => {
		const journal = journalProfitAndLoss(entries, precision, options);
		expect(journal.totalIncome).toBe(400);
		expect(journal.totalExpenses).toBe(740);
		expect(journal.netProfit).toBe(-340);
		const phase1 = profitAndLoss(entries, precision);
		expect(phase1.netSales).toBe(360);
		expect(phase1.cogs).toBe(200);
		// Phase 1 has no stock-adjustment line; the 100 adjustment is the
		// only difference between the two net profits.
		expect(phase1.netProfit - journal.netProfit).toBe(100);
	});

	it("runs a ledger and daily cash book with closing balances", () => {
		const cash = ledger(entries, precision, "Cash in Hand", options);
		expect(cash.opening).toBe(0);
		expect(cash.closing).toBe(-48);
		expect(cash.rows.at(-1).balance).toBe(-48);
		const ranged = ledger(
			entries,
			precision,
			"Cash in Hand",
			options,
			"2026-01-06",
			"",
		);
		expect(ranged.opening).toBe(102);
		expect(ranged.closing).toBe(-48);
		const book = cashBook(entries, precision, "Bank", options);
		expect(
			book.rows.find((r: any) => r.date === "2026-01-03")?.closing,
		).toBe(-680);
		expect(book.closing).toBe(1220);
	});

	it("derives an audit trail, latest first, with user names", () => {
		const trail = auditTrail(entries, [
			{ id: "admin", name: "Admin" },
			{ id: "cashier1", name: "Bilal" },
		]);
		expect(trail[0].kind).toBe("Journals");
		expect(trail[0].byName).toBe("Admin");
		expect(trail.find((r: any) => r.kind === "Sale")?.byName).toBe("Bilal");
		expect(trail.find((r: any) => r.reference === "PAY1")?.summary).toMatch(
			/Received 500/,
		);
	});
});
