import { describe, expect, it } from "vitest";
import { applyRows } from "../src/offline/terminal/records.mjs";
import {
	bill,
	customerBalances,
	summary,
} from "../src/offline/terminal/billing.mjs";
import {
	accountBalances,
	balanceSheet,
	journalEntries,
	trialBalance,
} from "../src/offline/terminal/accounting.mjs";
import { canSaveKind } from "../src/offline/terminal/permissions.mjs";
import { recordsForERP } from "../src/offline/terminal/erpLink.mjs";
import {
	partyBalances,
	profitAndLoss,
} from "../src/offline/terminal/reports.mjs";
import {
	campaigns,
	catalogJson,
	crmSegments,
	dueRecurring,
	fillTemplate,
	jobCards,
	nextOccasion,
	overdueRentals,
	parseOnlineOrders,
	partyStatement,
	rentalItems,
	rentalQuote,
	shopifyCsv,
	statementHtml,
	statementText,
	stockSyncCsv,
	upcomingOccasions,
	waLink,
	wooCommerceCsv,
} from "../src/offline/terminal/verticals.mjs";

// Phase 4E: service/repair jobs, CRM & campaigns, rentals,
// subscriptions/recurring, e-commerce file sync and party
// statements. Money is checked through the derived journal.
const settings: Record<string, any> = {
	company: "Test Store",
	warehouse: "Main Store",
	priceList: "Retail",
	customer: "Walk-In",
	currency: "PKR",
	precision: 2,
	timezone: "Asia/Karachi",
	cash: "Cash",
	bank: "Bank transfer",
};
const admin = { id: "a1", name: "Admin", role: "admin" };
const cashier = { id: "c1", name: "Cashier", role: "cashier" };
const at = (day: number, hour = 10) => Date.UTC(2026, 0, day, hour);
const options = { cashMethod: "Cash", bankMethod: "Bank transfer" };

function freshBook() {
	const localState = { id: "co1", settings };
	let book: any = { company: "co1", revision: 0, entries: [] };
	const add = (kind: string, rows: any[], update = false, when = at(1)) => {
		book = applyRows(book, { kind, rows, update }, localState, admin, when);
		return book;
	};
	const act = (data: any, when = at(5)) => {
		const result: any = bill(
			book,
			{ revision: book.revision, ...data },
			localState,
			admin,
			when,
		);
		book = {
			company: "co1",
			revision: result.revision,
			entries: result.entries,
		};
		return result;
	};
	add("Items", [
		{
			code: "TEA",
			name: "Tea 500g",
			unit: "Pc",
			barcode: "111",
			category: "Grocery",
		},
	]);
	add("Prices", [{ list: "Retail", item: "TEA", unit: "Pc", rate: "1000" }]);
	add("Opening", [
		{
			reference: "O1",
			date: "2025-01-01",
			item: "TEA",
			unit: "Pc",
			quantity: "50",
		},
	]);
	add("Customers", [
		{
			code: "C1",
			name: "Ali",
			phone: "923001234567",
			birthday: "1990-01-10",
			anniversary: "2015-06-15",
		},
		{ code: "C2", name: "Bina", phone: "923009999999" },
	]);
	return { add, act, book: () => book };
}
const balanced = (entries: any[]) => {
	expect(trialBalance(entries, 2, options).balanced).toBe(true);
	expect(balanceSheet(entries, 2, options).balanced).toBe(true);
};
const account = (entries: any[], name: string) =>
	accountBalances(entries, 2, options).find((row: any) => row.name === name)
		?.balance;

describe("service / repair jobs", () => {
	it("job card lifecycle completes into a service invoice (credit) with journal", () => {
		const { add, act, book } = freshBook();
		add("JobCards", [
			{
				reference: "JOB-1",
				date: "2026-01-02",
				customer: "C1",
				device: "Samsung A54",
				serial: "SN1",
				issue: "Cracked screen",
				estimate: "5000",
				charges: "",
				parts: "",
				status: "Received",
				saleRef: "",
				payMethod: "",
				statusDate: "2026-01-02",
			},
		]);
		const job = () =>
			book().entries.find((r: any) => r.kind === "JobCards");
		add("JobCards", [{ ...job(), status: "In Progress" }], true);
		add(
			"JobCards",
			[
				{
					...job(),
					status: "Ready",
					charges: "6500",
					parts: "LCD panel",
				},
			],
			true,
		);
		// Customer/device cannot be rewritten on update.
		expect(() =>
			add("JobCards", [{ ...job(), device: "Other" }], true),
		).toThrow(/Only status/);
		const result = act({
			jobComplete: {
				reference: "JOB-1",
				charges: "6500",
				method: "Credit",
			},
		});
		expect(result.receipt.serviceRef).toBe("JOB-1");
		expect(result.receipt.balance).toBe(6500);
		expect(job().status).toBe("Delivered");
		expect(job().saleRef).toBe(result.receipt.reference);
		// Dr Receivable, Cr Service Income; khata balance moves.
		expect(account(book().entries, "Accounts Receivable")).toBe(6500);
		expect(account(book().entries, "Service Income")).toBe(-6500);
		expect(customerBalances(book().entries, 2).C1).toBe(6500);
		balanced(book().entries);
		// Cannot complete twice or edit the invoiced card.
		expect(() =>
			act({
				jobComplete: {
					reference: "JOB-1",
					charges: "1",
					method: "Cash",
				},
			}),
		).toThrow(/already invoiced/);
		expect(() =>
			add("JobCards", [{ ...job(), charges: "1" }], true),
		).toThrow(/invoiced and locked/);
		expect(jobCards(book().entries, 2)[0].invoiced).toBe(true);
	});

	it("cash job posts Dr Cash and summary sees the cash", () => {
		const { add, act, book } = freshBook();
		add("JobCards", [
			{
				reference: "JOB-2",
				date: "2026-01-02",
				customer: "C2",
				device: "Laptop",
				issue: "Fan noise",
				estimate: "2000",
				status: "Received",
			},
		]);
		act({
			jobComplete: {
				reference: "JOB-2",
				charges: "2500",
				method: "Cash",
			},
		});
		expect(account(book().entries, "Cash in Hand")).toBe(2500);
		expect(summary(book().entries, 2).methods).toContainEqual({
			method: "Cash",
			amount: 2500,
		});
		balanced(book().entries);
	});
});

describe("CRM segments, occasions and campaigns", () => {
	it("derives segments from sales/khata and occasion reminders", () => {
		const { act, book } = freshBook();
		// Ali buys on credit in January; Bina bought long ago (inactive).
		act({
			sale: {
				customer: "C1",
				lines: [{ item: "TEA", unit: "Pc", quantity: "3" }],
				discount: "0",
				percent: false,
				tax: "0",
				cash: "0",
				bank: "0",
				credit: true,
			},
		});
		act(
			{
				sale: {
					customer: "C2",
					lines: [{ item: "TEA", unit: "Pc", quantity: "1" }],
					discount: "0",
					percent: false,
					tax: "0",
					cash: "1000",
					bank: "0",
					credit: false,
				},
			},
			Date.UTC(2025, 10, 1, 10),
		);
		const segments = crmSegments(book().entries, 2, "2026-01-06");
		expect(segments.topSpenders[0]).toMatchObject({
			code: "C1",
			spent: 3000,
		});
		expect(segments.outstanding.map((r: any) => r.code)).toEqual(["C1"]);
		expect(segments.outstanding[0].balance).toBe(3000);
		expect(segments.inactive.map((r: any) => r.code)).toEqual(["C2"]);
		expect(segments.newThisMonth.map((r: any) => r.code)).toContain("C1");
		expect(segments.occasions).toContainEqual(
			expect.objectContaining({
				code: "C1",
				occasion: "Birthday",
				next: "2026-01-10",
				inDays: 4,
			}),
		);
		expect(nextOccasion("2015-06-15", "2026-01-06")).toBe("2026-06-15");
		expect(nextOccasion("1990-01-10", "2026-01-11")).toBe("2027-01-10");
		expect(upcomingOccasions(book().entries, "2026-01-06", 3)).toEqual([]);
	});

	it("campaign templates save and WhatsApp links carry the filled message", () => {
		const { add, book } = freshBook();
		add("Campaigns", [
			{
				code: "CAMP-1",
				name: "Eid offer",
				data: "Assalam-o-Alaikum {name}! Eid offer at {store}. Balance: {balance}",
				status: "Active",
			},
		]);
		const [campaign] = campaigns(book().entries);
		const message = fillTemplate(
			campaign.message,
			{ name: "Ali", balance: 3000 },
			"Test Store",
		);
		expect(message).toBe(
			"Assalam-o-Alaikum Ali! Eid offer at Test Store. Balance: 3000",
		);
		expect(waLink("923001234567", message)).toBe(
			"https://wa.me/923001234567?text=" + encodeURIComponent(message),
		);
		expect(waLink("", message)).toBe("");
		expect(() =>
			add("Campaigns", [
				{ code: "CAMP-2", name: "Empty", data: "", status: "Active" },
			]),
		).toThrow(/campaign message/);
	});
});

describe("rentals", () => {
	const seedRental = () => {
		const ctx = freshBook();
		ctx.add("RentalItems", [
			{
				code: "GEN",
				name: "Generator 5kVA",
				dailyRate: "2000",
				deposit: "10000",
				quantity: "1",
				status: "Active",
			},
		]);
		ctx.add("Rentals", [
			{
				reference: "RNT-1",
				date: "2026-01-03",
				customer: "C1",
				rentalItem: "GEN",
				quantity: "1",
				startDate: "2026-01-03",
				dueDate: "2026-01-05",
				deposit: "10000",
				depositMethod: "Cash",
				status: "Out",
			},
		]);
		return ctx;
	};

	it("deposit is a liability, availability and overdue derive, return settles", () => {
		const { add, book } = seedRental();
		expect(account(book().entries, "Rental Deposits")).toBe(-10000);
		expect(account(book().entries, "Cash in Hand")).toBe(10000);
		expect(rentalItems(book().entries, 2)[0]).toMatchObject({
			owned: 1,
			out: 1,
			available: 0,
		});
		// Second checkout of the only unit is refused.
		expect(() =>
			add("Rentals", [
				{
					reference: "RNT-2",
					date: "2026-01-04",
					customer: "C2",
					rentalItem: "GEN",
					quantity: "1",
					startDate: "2026-01-04",
					dueDate: "2026-01-06",
					deposit: "10000",
					depositMethod: "Cash",
					status: "Out",
				},
			]),
		).toThrow(/available/);
		const overdue = overdueRentals(book().entries, 2, "2026-01-07");
		expect(overdue).toHaveLength(1);
		expect(overdue[0]).toMatchObject({
			derivedStatus: "Overdue",
			lateDays: 2,
			lateFee: 4000,
		});
		expect(
			rentalQuote(
				{ dailyRate: "2000" },
				1,
				"2026-01-03",
				"2026-01-05",
				"2026-01-07",
				2,
			),
		).toMatchObject({
			rentDays: 2,
			lateDays: 2,
			rent: 4000,
			lateFee: 4000,
			total: 8000,
		});
		const row = book().entries.find((r: any) => r.kind === "Rentals");
		// Unbalanced settlement is refused.
		expect(() =>
			add(
				"Rentals",
				[
					{
						...row,
						status: "Returned",
						returnDate: "2026-01-07",
						charges: "8000",
						refund: "1000",
						extraDue: "0",
					},
				],
				true,
			),
		).toThrow(/must balance/);
		add(
			"Rentals",
			[
				{
					...row,
					status: "Returned",
					returnDate: "2026-01-07",
					charges: "8000",
					refund: "2000",
					extraDue: "0",
				},
			],
			true,
		);
		expect(account(book().entries, "Rental Deposits")).toBe(0);
		expect(account(book().entries, "Rental Income")).toBe(-8000);
		expect(account(book().entries, "Cash in Hand")).toBe(8000);
		expect(rentalItems(book().entries, 2)[0].available).toBe(1);
		expect(profitAndLoss(book().entries, 2).rentalIncome).toBe(8000);
		const totals = summary(book().entries, 2).totals;
		expect(totals["Rental deposits"]).toBe(10000);
		expect(totals["Rental refunds"]).toBe(2000);
		balanced(book().entries);
		// Settled row locks.
		const settled = book().entries.find((r: any) => r.kind === "Rentals");
		expect(() =>
			add("Rentals", [{ ...settled, charges: "1" }], true),
		).toThrow(/settled and locked/);
	});

	it("extra charges on khata become receivable and party balance", () => {
		const { add, book } = seedRental();
		const row = book().entries.find((r: any) => r.kind === "Rentals");
		add(
			"Rentals",
			[
				{
					...row,
					status: "Returned",
					returnDate: "2026-01-05",
					charges: "13000",
					refund: "0",
					extraDue: "3000",
					payMethod: "Credit",
				},
			],
			true,
		);
		expect(account(book().entries, "Accounts Receivable")).toBe(3000);
		expect(customerBalances(book().entries, 2).C1).toBe(3000);
		expect(
			partyBalances(book().entries, 2, "2026-01-06").customers.find(
				(r: any) => r.code === "C1",
			)?.balance,
		).toBe(3000);
		balanced(book().entries);
	});
});

describe("recurring / subscriptions", () => {
	it("fixed-amount template generates a credit invoice and advances due date", () => {
		const { add, act, book } = freshBook();
		add("Recurring", [
			{
				reference: "SUB-1",
				date: "2026-01-01",
				customer: "C1",
				description: "Monthly water delivery",
				amount: "4500",
				cycle: "Monthly",
				nextDue: "2026-01-05",
				status: "Active",
				data: "",
			},
		]);
		expect(dueRecurring(book().entries, 2, "2026-01-05")).toHaveLength(1);
		const result = act({ recurringGenerate: { reference: "SUB-1" } });
		expect(result.receipt).toMatchObject({
			recurringRef: "SUB-1",
			recurringPeriod: "2026-01-05",
			balance: 4500,
			total: 4500,
		});
		expect(result.recurring.nextDue).toBe("2026-02-05");
		expect(account(book().entries, "Accounts Receivable")).toBe(4500);
		expect(account(book().entries, "Sales")).toBe(-4500);
		// Not due again until February; a same-day retry is refused.
		expect(() =>
			act({ recurringGenerate: { reference: "SUB-1" } }),
		).toThrow(/not due until 2026-02-05/);
		balanced(book().entries);
	});

	it("item template prices from the price list and deducts stock; weekly advances 7 days", () => {
		const { add, act, book } = freshBook();
		add("Recurring", [
			{
				reference: "SUB-2",
				date: "2026-01-01",
				customer: "C2",
				description: "Weekly tea",
				amount: "",
				cycle: "Weekly",
				nextDue: "2026-01-05",
				status: "Active",
				data: JSON.stringify([
					{ item: "TEA", unit: "Pc", quantity: "2" },
				]),
			},
		]);
		const result = act({ recurringGenerate: { reference: "SUB-2" } });
		expect(result.receipt.total).toBe(2000);
		expect(result.receipt.lines[0]).toMatchObject({
			item: "TEA",
			received: 2,
		});
		expect(result.recurring.nextDue).toBe("2026-01-12");
		expect(wooCommerceCsv(book().entries, settings)).toContain("48");
		balanced(book().entries);
	});
});

describe("e-commerce file sync", () => {
	it("exports WooCommerce, Shopify, JSON and stock feeds from items/prices/stock", () => {
		const { book } = freshBook();
		const woo = wooCommerceCsv(book().entries, settings);
		expect(woo.split("\n")[0]).toContain("Regular price");
		expect(woo).toContain("simple,TEA,Tea 500g,1,1000,Grocery,1,50,111");
		const shopify = shopifyCsv(book().entries, settings);
		expect(shopify.split("\n")[0]).toContain("Variant SKU");
		expect(shopify).toContain("tea-500g-tea,Tea 500g");
		expect(
			JSON.parse(catalogJson(book().entries, settings)).products[0],
		).toMatchObject({
			sku: "TEA",
			price: "1000",
			stock: 50,
		});
		expect(stockSyncCsv(book().entries, settings)).toContain(
			"TEA,Tea 500g,1000,50",
		);
	});

	it("imports online orders as bank-paid sales, deducts stock, skips duplicates", () => {
		const { act, book } = freshBook();
		const csv =
			"order_id,customer,phone,sku,quantity,price\n" +
			"ORD-1,Ali,923001234567,TEA,3,900\n" +
			"ORD-2,New Buyer,923008888888,TEA,1,950\n";
		expect(parseOnlineOrders(csv)).toHaveLength(2);
		const result = act({ onlineImport: { csv } });
		expect(result.onlineImport).toEqual({
			imported: ["ORD-1", "ORD-2"],
			skipped: [],
		});
		const sales = book().entries.filter((r: any) => r.onlineOrderId);
		expect(sales.map((r: any) => r.total)).toEqual([2700, 950]);
		expect(sales[0].customerCode).toBe("C1"); // matched by phone
		expect(account(book().entries, "Bank")).toBe(3650);
		expect(summary(book().entries, 2).methods).toContainEqual({
			method: "Bank transfer",
			amount: 3650,
		});
		expect(stockSyncCsv(book().entries, settings)).toContain(
			"TEA,Tea 500g,1000,46",
		);
		// New buyer became a customer; re-import is a no-op.
		expect(
			book().entries.some(
				(r: any) => r.kind === "Customers" && r.name === "New Buyer",
			),
		).toBe(true);
		const again = act({ onlineImport: { csv } });
		expect(again.onlineImport).toEqual({
			imported: [],
			skipped: ["ORD-1", "ORD-2"],
		});
		expect(book().entries.filter((r: any) => r.onlineOrderId)).toHaveLength(
			2,
		);
		// Unknown SKU aborts the whole import.
		expect(() =>
			act({
				onlineImport: {
					csv: "order_id,customer,phone,sku,quantity,price\nORD-9,Ali,,NOPE,1,10\n",
				},
			}),
		).toThrow(/Unknown SKU NOPE/);
		balanced(book().entries);
	});
});

describe("party statements", () => {
	it("customer statement shows opening, invoices, payments, running balance and ageing", () => {
		const { add, act, book } = freshBook();
		add(
			"Customers",
			[
				{
					code: "C1",
					name: "Ali",
					phone: "923001234567",
					openingBalance: "1000",
					birthday: "1990-01-10",
				},
			],
			true,
		);
		act({
			sale: {
				customer: "C1",
				lines: [{ item: "TEA", unit: "Pc", quantity: "2" }],
				discount: "0",
				percent: false,
				tax: "0",
				cash: "0",
				bank: "0",
				credit: true,
			},
		});
		add("Payments", [
			{
				reference: "PAY-1",
				date: "2026-01-06",
				partyType: "Customer",
				party: "C1",
				amount: "1500",
				method: "Cash",
				remarks: "",
			},
		]);
		const statement = partyStatement(
			book().entries,
			2,
			"Customer",
			"C1",
			"2026-01-06",
		);
		expect(statement.opening).toBe(1000);
		expect(statement.lines.map((r: any) => r.balance)).toEqual([
			1000, 3000, 1500,
		]);
		expect(statement.balance).toBe(1500);
		expect(statement.ageing.current + statement.ageing.over90).toBe(1500);
		expect(statementText(statement, settings)).toContain(
			"Balance due: 1500.00 PKR",
		);
		const html = statementHtml(statement, settings);
		expect(html).toContain("<title>Statement — Ali</title>");
		expect(html).toContain("Balance due: 1500.00 PKR");
		expect(
			partyStatement(book().entries, 2, "Customer", "NOPE"),
		).toBeNull();
	});

	it("supplier statement shows purchases, paid-at-purchase and payments", () => {
		const { add, book } = freshBook();
		add("Suppliers", [
			{ code: "S1", name: "Supplier One", openingBalance: "500" },
		]);
		add("Purchases", [
			{
				reference: "P1",
				date: "2026-01-03",
				supplier: "S1",
				item: "TEA",
				unit: "Pc",
				quantity: "10",
				rate: "600",
				paid: "2000",
				method: "Cash",
			},
		]);
		add("Payments", [
			{
				reference: "PAY-2",
				date: "2026-01-06",
				partyType: "Supplier",
				party: "S1",
				amount: "1000",
				method: "Cash",
				remarks: "",
			},
		]);
		const statement = partyStatement(
			book().entries,
			2,
			"Supplier",
			"S1",
			"2026-01-06",
		);
		expect(
			statement.lines.map((r: any) => [r.description, r.balance]),
		).toEqual([
			["Opening balance", 500],
			["Purchase", 6500],
			["Paid at purchase", 4500],
			["Payment made · Cash", 3500],
		]);
		expect(statement.balance).toBe(3500);
	});
});

describe("permissions and ERP filter", () => {
	it("new kinds map to Operations/Parties; default cashier stays Billing+Quotations", () => {
		for (const kind of ["JobCards", "RentalItems", "Rentals", "Recurring"])
			expect(canSaveKind(cashier, settings, kind)).toBe(false);
		expect(canSaveKind(cashier, settings, "Campaigns")).toBe(false);
		const opsCashier = {
			...cashier,
			permissions: { modules: ["operations"], maxDiscountPercent: null },
		};
		for (const kind of [
			"JobCards",
			"RentalItems",
			"Rentals",
			"Recurring",
			"Campaigns",
		])
			expect(canSaveKind(opsCashier, settings, kind)).toBe(true);
		expect(canSaveKind(admin, settings, "JobCards")).toBe(true);
	});

	it("ERP export excludes vertical registers and service/recurring sales", () => {
		const { add, act, book } = freshBook();
		add("JobCards", [
			{
				reference: "JOB-1",
				date: "2026-01-02",
				customer: "C1",
				device: "Phone",
				issue: "Screen",
				estimate: "100",
				status: "Received",
			},
		]);
		add("Campaigns", [
			{
				code: "CAMP-1",
				name: "Offer",
				data: "Hi {name}",
				status: "Active",
			},
		]);
		act({
			jobComplete: { reference: "JOB-1", charges: "100", method: "Cash" },
		});
		const exported = recordsForERP(book(), []);
		const kinds = exported.map((r: any) => r.kind);
		expect(kinds).not.toContain("JobCards");
		expect(kinds).not.toContain("Campaigns");
		expect(exported.some((r: any) => r.serviceRef)).toBe(false);
		// Journal still balances with the service sale present locally.
		expect(
			journalEntries(book().entries, 2, options).some(
				(r: any) => r.account === "Service Income",
			),
		).toBe(true);
		balanced(book().entries);
	});
});
