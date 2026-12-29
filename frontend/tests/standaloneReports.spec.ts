import { describe, expect, it } from "vitest";
import {
	dailySales,
	expensesByAccount,
	partyBalances,
	profitAndLoss,
	salesByItem,
	stockReport,
	taxSummary,
	toCsv,
} from "../src/offline/terminal/reports.mjs";

// Small fixture book. Tea is bought twice (10 @ 40, then 10 @ 60) so its
// weighted-average cost is 50; rice costs 50; soap has opening stock only.
const entries = [
	{
		kind: "Items",
		code: "TEA",
		name: "Tea",
		category: "Grocery",
		unit: "Pc",
		barcode: "111",
		reorderLevel: "10",
	},
	{
		kind: "Items",
		code: "RICE",
		name: "Rice",
		category: "Grocery",
		unit: "Kg",
		barcode: "222",
	},
	{
		kind: "Items",
		code: "SOAP",
		name: "Soap",
		category: "Care",
		unit: "Pc",
		barcode: "333",
		reorderLevel: "2",
	},
	{
		kind: "Customers",
		code: "C1",
		name: "Ayesha",
		phone: "",
		list: "Retail",
		openingBalance: "100",
	},
	{ kind: "Customers", code: "C2", name: "Bilal", phone: "", list: "Retail" },
	{
		kind: "Suppliers",
		code: "S1",
		name: "Supplier One",
		phone: "",
		openingBalance: "50",
	},
	{ kind: "Suppliers", code: "S2", name: "Idle Supplier", phone: "" },
	{
		kind: "Opening",
		reference: "O1",
		date: "2026-09-01",
		item: "SOAP",
		unit: "Pc",
		quantity: "1",
		received: 1,
	},
	{
		kind: "Purchases",
		reference: "P1",
		date: "2026-10-01",
		supplier: "S1",
		item: "TEA",
		unit: "Pc",
		quantity: "10",
		rate: "40",
		paid: "200",
		method: "Cash",
		received: 10,
		total: 400,
		invoiceTotal: 650,
		outstanding: 450,
	},
	{
		kind: "Purchases",
		reference: "P1",
		date: "2026-10-01",
		supplier: "S1",
		item: "RICE",
		unit: "Kg",
		quantity: "5",
		rate: "50",
		paid: "",
		method: "Cash",
		received: 5,
		total: 250,
	},
	{
		kind: "Purchases",
		reference: "P2",
		date: "2026-11-15",
		supplier: "S1",
		item: "TEA",
		unit: "Pc",
		quantity: "10",
		rate: "60",
		paid: "600",
		method: "Cash",
		received: 10,
		total: 600,
		invoiceTotal: 600,
		outstanding: 0,
	},
	{
		kind: "Sale",
		reference: "S-OLD",
		date: "2026-10-20",
		customer: "Ayesha",
		customerCode: "C1",
		lines: [
			{
				item: "SOAP",
				name: "Soap",
				unit: "Pc",
				quantity: 1,
				received: 1,
				rate: "100",
				amount: 100,
			},
		],
		gross: 100,
		discount: 0,
		tax: 10,
		taxRate: 10,
		total: 110,
		cash: 30,
		bank: 0,
		due: 30,
		change: 0,
		balance: 80,
		cashier: "Admin",
	},
	{
		kind: "Sale",
		reference: "S-1",
		date: "2026-12-20",
		customer: "Ayesha",
		customerCode: "C1",
		lines: [
			{
				item: "TEA",
				name: "Tea",
				unit: "Pc",
				quantity: 4,
				received: 4,
				rate: "60",
				amount: 240,
			},
			{
				item: "RICE",
				name: "Rice",
				unit: "Kg",
				quantity: 2,
				received: 2,
				rate: "70",
				amount: 140,
			},
		],
		gross: 380,
		discount: 30,
		tax: 35,
		taxRate: 10,
		total: 385,
		cash: 185,
		bank: 0,
		due: 185,
		change: 0,
		balance: 200,
		cashier: "Admin",
	},
	{
		kind: "Return",
		reference: "R-1",
		original: "S-1",
		date: "2026-12-22",
		customer: "Ayesha",
		customerCode: "C1",
		lines: [
			{
				item: "TEA",
				name: "Tea",
				unit: "Pc",
				quantity: 1,
				received: 1,
				rate: "60",
				amount: 60,
			},
		],
		gross: 60,
		discount: 5,
		tax: 5.5,
		taxRate: 10,
		total: 60.5,
		cash: 10.5,
		bank: 0,
		due: 10.5,
		change: 0,
		balance: 50,
		cashier: "Admin",
	},
	{
		kind: "Expenses",
		reference: "E1",
		date: "2026-11-05",
		account: "Rent",
		amount: "20",
		method: "Cash",
		remarks: "",
	},
	{
		kind: "Expenses",
		reference: "E2",
		date: "2026-12-05",
		account: "Rent",
		amount: "100",
		method: "Cash",
		remarks: "",
	},
	{
		kind: "Expenses",
		reference: "E3",
		date: "2026-12-06",
		account: "Utilities",
		amount: "40",
		method: "Cash",
		remarks: "",
	},
	{
		kind: "Payments",
		reference: "PAY1",
		date: "2026-12-25",
		partyType: "Customer",
		party: "C1",
		amount: "120",
		method: "Cash",
		remarks: "",
	},
	{
		kind: "Payments",
		reference: "PAY2",
		date: "2026-12-26",
		partyType: "Supplier",
		party: "S1",
		amount: "300",
		method: "Cash",
		remarks: "",
	},
];
const precision = 2;
const today = "2026-12-29";

describe("standalone reports", () => {
	it("computes profit and loss with weighted-average COGS, excluding tax", () => {
		// December only: revenue 350 - 55; COGS tea (4-1)*50 + rice 2*50.
		expect(
			profitAndLoss(entries, precision, "2026-12-01", "2026-12-31"),
		).toEqual({
			sales: 350,
			refunds: 55,
			netSales: 295,
			cogs: 250,
			grossProfit: 45,
			expensesByAccount: [
				{ account: "Rent", amount: 100 },
				{ account: "Utilities", amount: 40 },
			],
			totalExpenses: 140,
			rentalIncome: 0,
			netProfit: -95,
		});
		// Whole book adds the October soap sale (no purchase cost) and rent.
		const all = profitAndLoss(entries, precision);
		expect(all.netSales).toBe(395);
		expect(all.cogs).toBe(250);
		expect(all.netProfit).toBe(-15);
	});

	it("reports stock value at average cost and flags low stock", () => {
		expect(stockReport(entries, precision)).toEqual([
			{
				item: "RICE",
				name: "Rice",
				unit: "Kg",
				barcode: "222",
				quantity: 3,
				avgCost: 50,
				value: 150,
				reorderLevel: null,
				low: true,
			},
			{
				item: "SOAP",
				name: "Soap",
				unit: "Pc",
				barcode: "333",
				quantity: 0,
				avgCost: 0,
				value: 0,
				reorderLevel: 2,
				low: true,
			},
			{
				item: "TEA",
				name: "Tea",
				unit: "Pc",
				barcode: "111",
				quantity: 17,
				avgCost: 50,
				value: 850,
				reorderLevel: 10,
				low: false,
			},
		]);
	});

	it("balances parties and ages unpaid documents FIFO", () => {
		const report = partyBalances(entries, precision, today);
		// Idle parties (Bilal, Idle Supplier) are omitted.
		expect(report.customers).toHaveLength(1);
		expect(report.suppliers).toHaveLength(1);
		// Ayesha: 100 opening + (80 + 200 - 50) credit - 120 paid = 210.
		// Credits (120 payment + 50 return) clear the opening balance and
		// 70 of the October sale, leaving 10 in 61-90 and 200 current.
		expect(report.customers[0]).toEqual({
			code: "C1",
			name: "Ayesha",
			opening: 100,
			creditSales: 230,
			payments: 120,
			balance: 210,
			ageing: { current: 200, d31_60: 0, d61_90: 10, over90: 0 },
		});
		// Supplier One: 50 + 1250 purchases - 800 paid at purchase - 300
		// later payment = 200, all from the 2026-11-15 invoice (31-60).
		expect(report.suppliers[0]).toEqual({
			code: "S1",
			name: "Supplier One",
			opening: 50,
			purchases: 1250,
			returns: 0,
			paid: 800,
			payments: 300,
			balance: 200,
			ageing: { current: 0, d31_60: 200, d61_90: 0, over90: 0 },
		});
		expect(report.totalReceivables).toBe(210);
		expect(report.totalPayables).toBe(200);
	});

	it("keeps an unpaid opening balance in the 90+ bucket", () => {
		const report = partyBalances(
			[
				{
					kind: "Customers",
					code: "C9",
					name: "Old Debt",
					phone: "",
					list: "Retail",
					openingBalance: "75",
				},
			],
			precision,
			today,
		);
		expect(report.customers[0].balance).toBe(75);
		expect(report.customers[0].ageing).toEqual({
			current: 0,
			d31_60: 0,
			d61_90: 0,
			over90: 75,
		});
	});

	it("summarises sales by item, expenses and tax for a range", () => {
		expect(
			salesByItem(entries, precision, "2026-12-01", "2026-12-31"),
		).toEqual([
			{ item: "TEA", name: "Tea", quantity: 3, revenue: 180 },
			{ item: "RICE", name: "Rice", quantity: 2, revenue: 140 },
		]);
		expect(expensesByAccount(entries, precision)).toEqual([
			{ account: "Rent", amount: 120, count: 2 },
			{ account: "Utilities", amount: 40, count: 1 },
		]);
		const tax = taxSummary(entries, precision, "2026-12-01", "2026-12-31");
		expect(tax.outputTax).toBe(29.5);
		expect(tax.inputTax).toBeNull();
		expect(tax.netTax).toBe(29.5);
		expect(tax.note).toMatch(/No input tax recorded/);
	});

	it("nets recorded purchase input tax against output tax", () => {
		const withTax = [
			...entries,
			{
				kind: "Purchases",
				reference: "P3",
				date: "2026-12-10",
				supplier: "S1",
				item: "TEA",
				unit: "Pc",
				quantity: "10",
				rate: "118",
				paid: "1180",
				method: "Cash",
				tax: "180",
				received: 10,
				total: 1180,
				invoiceTotal: 1180,
				outstanding: 0,
			},
		];
		const tax = taxSummary(withTax, precision, "2026-12-01", "2026-12-31");
		expect(tax.outputTax).toBe(29.5);
		expect(tax.inputTax).toBe(180);
		expect(tax.netTax).toBe(-150.5);
	});

	it("builds a daily sales series ending today, oldest first", () => {
		const days = dailySales(entries, precision, 10, today);
		expect(days).toHaveLength(10);
		expect(days[0]).toEqual({ date: "2026-12-20", sales: 385, net: 385 });
		expect(days[2]).toEqual({ date: "2026-12-22", sales: 0, net: -60.5 });
		expect(days[9]).toEqual({ date: "2026-12-29", sales: 0, net: 0 });
	});

	it("escapes CSV cells, quotes and spreadsheet formulas", () => {
		const csv = toCsv(
			[
				{ name: 'A, "B"', note: "=2+2", amount: -5, empty: null },
				{ name: "Plain", note: "line\nbreak", amount: 10, empty: "" },
			],
			[
				{ key: "name", label: "Name" },
				{ key: "note", label: "Note" },
				{ key: "amount", label: "Amount" },
				{ key: "empty", label: "Empty" },
			],
		);
		expect(csv).toBe(
			'Name,Note,Amount,Empty\n"A, ""B""",\'=2+2,-5,\nPlain,"line\nbreak",10,\n',
		);
		expect(toCsv([{ a: 1, b: "x" }], ["a", "b"])).toBe("a,b\n1,x\n");
		expect(toCsv([], ["a"])).toBe("a\n");
	});
});
