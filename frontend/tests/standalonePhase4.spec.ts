import { describe, expect, it } from "vitest";
import { applyRows } from "../src/offline/terminal/records.mjs";
import { recordsForERP } from "../src/offline/terminal/erpLink.mjs";
import {
	bookMovements,
	matchSuggestions,
	parseStatementAmount,
	parseStatementCsv,
	parseStatementDate,
	reconciliation,
	statementReference,
} from "../src/offline/terminal/bankRec.mjs";
import { exportSheets, xlsxBytes } from "../src/offline/terminal/exportBook.mjs";
import { backupDue, backupStatus } from "../src/offline/terminal/backup.mjs";

// Phase 4A slice 1: bank reconciliation, export center, backup schedule.
// Fixture book (precision 2): a bank-paid sale, a bank expense and a
// khata payment into the bank, plus imported statement lines.
const precision = 2;
const options = { cashMethod: "Cash", bankMethod: "Bank transfer" };
const at = (day: number) => Date.UTC(2026, 0, day);
const sale = {
	kind: "Sale",
	reference: "S-1",
	date: "2026-01-05",
	customer: "Ali",
	customerCode: "C1",
	gross: 1000,
	discount: 0,
	tax: 0,
	total: 1000,
	due: 0,
	bank: 1000,
	balance: 0,
	cashMethod: "Cash",
	bankMethod: "Bank transfer",
	lines: [
		{ item: "TEA", name: "Tea", unit: "Pc", quantity: 1, rate: 1000, amount: 1000, received: 1 },
	],
	by: "admin",
	created: at(5),
};
const entries: Record<string, any>[] = [
	{ kind: "Items", code: "TEA", name: "Tea", unit: "Pc", by: "admin", created: at(1) },
	{
		kind: "Opening", reference: "O1", date: "2026-01-01", item: "TEA",
		unit: "Pc", quantity: "10", received: 10, by: "admin", created: at(1),
	},
	sale,
	{
		kind: "Expenses", reference: "E1", date: "2026-01-06", account: "Rent",
		amount: "400", method: "Bank transfer", by: "admin", created: at(6),
	},
	{
		kind: "BankStatement", reference: "BS-1", date: "2026-01-06",
		account: "Bank", description: "Card sale", amount: "1000",
		bankReference: "R1", status: "Unmatched", matchedRef: "",
		by: "admin", created: at(7),
	},
	{
		kind: "BankStatement", reference: "BS-2", date: "2026-01-06",
		account: "Bank", description: "Rent", amount: "-400",
		bankReference: "", status: "Unmatched", matchedRef: "",
		by: "admin", created: at(7),
	},
	{
		kind: "BankStatement", reference: "BS-3", date: "2026-01-07",
		account: "Bank", description: "Bank charges", amount: "-50",
		bankReference: "", status: "Unmatched", matchedRef: "",
		by: "admin", created: at(7),
	},
];

describe("bank reconciliation", () => {
	it("derives signed book movements for the bank account", () => {
		const movements = bookMovements(entries, precision, options, "Bank");
		expect(movements.map((m: any) => [m.reference, m.amount])).toEqual([
			["S-1", 1000],
			["E1", -400],
		]);
		expect(new Set(movements.map((m: any) => m.id)).size).toBe(2);
	});

	it("suggests exact-amount matches within the date window only", () => {
		const suggestions = matchSuggestions(entries, precision, options, "Bank");
		expect(suggestions.map((s: any) => s.reference)).toEqual(["BS-1", "BS-2"]);
		expect(suggestions[0].movement.reference).toBe("S-1");
		// A zero-day window still matches same-day rent but not the
		// sale that cleared a day after it was recorded.
		const sameDay = matchSuggestions(entries, precision, options, "Bank", 0);
		expect(sameDay.map((s: any) => s.reference)).toEqual(["BS-2"]);
	});

	it("never suggests a movement already matched to another line", () => {
		const movement = bookMovements(entries, precision, options, "Bank")[0];
		const matched = entries.map((r) =>
			r.reference === "BS-1"
				? { ...r, status: "Matched", matchedRef: movement.id }
				: r,
		);
		const suggestions = matchSuggestions(matched, precision, options, "Bank");
		expect(suggestions.map((s: any) => s.reference)).toEqual(["BS-2"]);
	});

	it("reports book, statement, reconciled and difference balances", () => {
		const rec = reconciliation(entries, precision, options, "Bank");
		expect(rec.bookBalance).toBe(600);
		expect(rec.statementBalance).toBe(550);
		expect(rec.reconciledBalance).toBe(0);
		expect(rec.difference).toBe(-50); // the unmatched bank charge
		expect(rec.unmatchedStatement).toHaveLength(3);
		expect(rec.unmatchedBook).toHaveLength(2);

		const movement = bookMovements(entries, precision, options, "Bank")[0];
		const matched = entries.map((r) =>
			r.reference === "BS-1"
				? { ...r, status: "Matched", matchedRef: movement.id }
				: r.reference === "BS-3"
					? { ...r, status: "Ignored" }
					: r,
		);
		const after = reconciliation(matched, precision, options, "Bank");
		expect(after.reconciledBalance).toBe(1000);
		expect(after.statementBalance).toBe(600); // ignored charge excluded
		expect(after.difference).toBe(0);
		expect(after.matchedCount).toBe(1);
		expect(after.ignoredCount).toBe(1);
		expect(after.unmatchedBook.map((m: any) => m.reference)).toEqual(["E1"]);
	});

	it("parses tolerant bank CSV (headers, debit/credit, DR/CR, dates)", () => {
		const parsed = parseStatementCsv(
			[
				"Date,Description,Debit,Credit,Ref",
				'05/01/2026,Card sale,,"1,250.00",R1',
				'2026-01-06,Rent paid,"(20,000)",,R2',
				"07 Jan 2026,Transfer,500 DR,,",
				"Closing balance,,,,",
			].join("\n"),
		);
		expect(parsed.errors).toEqual([]);
		expect(parsed.rows).toEqual([
			{ date: "2026-01-05", description: "Card sale", amount: "1250", bankReference: "R1" },
			{ date: "2026-01-06", description: "Rent paid", amount: "-20000", bankReference: "R2" },
			{ date: "2026-01-07", description: "Transfer", amount: "-500", bankReference: "" },
		]);
		const bare = parseStatementCsv("2026-01-05,Sale,1250\n2026-01-06,Rent,-20000");
		expect(bare.rows).toHaveLength(2);
		expect(parseStatementCsv("hello,world").rows).toEqual([]);
		expect(parseStatementDate("31/02/2026")).toBe("");
		expect(parseStatementAmount("PKR 1,234.50 CR")).toBe("1234.5");
		expect(parseStatementAmount("-")).toBe("");
	});

	it("gives imported lines deterministic references for dedupe", () => {
		const row = { date: "2026-01-05", description: "Sale", amount: "1250", bankReference: "" };
		expect(statementReference("Bank", row, 0)).toBe(statementReference("Bank", row, 0));
		expect(statementReference("Bank", row, 0)).not.toBe(statementReference("Bank", row, 1));
		expect(statementReference("Bank", row, 0)).not.toBe(statementReference("Mobile Wallet", row, 0));
	});

	it("records validate statement lines and lock everything but status/match", () => {
		const state = {
			id: "store",
			settings: { precision, priceList: "Retail", cash: "Cash", bank: "Bank transfer" },
		};
		const admin = { id: "admin" };
		let book: any = { revision: 0, entries: [] };
		const row = {
			reference: "BS-1", date: "2026-01-06", account: "Bank",
			description: "Card sale", amount: "1000", bankReference: "R1",
			status: "Unmatched", matchedRef: "",
		};
		book = applyRows(book, { kind: "BankStatement", rows: [row] }, state, admin, 1);
		expect(book.entries[0].amount).toBe("1000");
		// Match update is allowed...
		book = applyRows(
			book,
			{
				kind: "BankStatement", update: true,
				rows: [{ ...row, status: "Matched", matchedRef: "Bank|2026-01-05|Sale|S-1|100000|0" }],
			},
			state, admin, 2,
		);
		expect(book.entries[0].status).toBe("Matched");
		// ...but rewriting the amount is not.
		expect(() =>
			applyRows(
				book,
				{ kind: "BankStatement", update: true, rows: [{ ...row, amount: "999" }] },
				state, admin, 3,
			),
		).toThrow(/Only status\/matchedRef can change/);
		expect(() =>
			applyRows(
				{ revision: 0, entries: [] },
				{ kind: "BankStatement", rows: [{ ...row, reference: "BS-9", amount: "0" }] },
				state, admin, 1,
			),
		).toThrow(/amount/);
		expect(() =>
			applyRows(
				{ revision: 0, entries: [] },
				{ kind: "BankStatement", rows: [{ ...row, reference: "BS-9", status: "Matched" }] },
				state, admin, 1,
			),
		).toThrow(/Matched lines need/);
	});

	it("keeps statement lines out of the ERPNext sync payload", () => {
		const output = recordsForERP({ entries }, []);
		expect(output.some((r: any) => r.kind === "BankStatement")).toBe(false);
		expect(output.some((r: any) => r.kind === "Sale")).toBe(true);
	});
});

describe("export full book", () => {
	const settings = {
		company: "Test Store", currency: "PKR", precision,
		cash: "Cash", bank: "Bank transfer",
	};
	it("builds accountant sheets with real numbers", () => {
		const sheets = exportSheets(entries, settings, "2026-01-08");
		const names = sheets.map((s: any) => s.name);
		for (const name of [
			"README", "Sales", "Sale Lines", "Journal", "Trial Balance",
			"Profit & Loss", "Balance Sheet", "Chart of Accounts",
			"Customer Balances", "Supplier Balances", "Stock", "Tax Summary",
			"Items", "Expenses", "BankStatement",
		])
			expect(names).toContain(name);
		const sales = sheets.find((s: any) => s.name === "Sales");
		expect(sales.rows[1]).toContain(1000);
		expect(sales.rows[1][8]).toBe(1000); // Total column stays numeric
		const trial = sheets.find((s: any) => s.name === "Trial Balance");
		const total = trial.rows.at(-1);
		expect(total[1]).toBe("TOTAL");
		expect(total[4]).toBe(total[5]); // debits equal credits
		const bank = sheets.find((s: any) => s.name === "BankStatement");
		expect(bank.rows).toHaveLength(4); // header + 3 lines
		expect(bank.rows[1]).toContain(1000); // amount numeric
	});

	it("renders a valid xlsx zip with every sheet", () => {
		const sheets = exportSheets(entries, settings, "2026-01-08");
		const bytes = xlsxBytes(sheets);
		expect(bytes[0]).toBe(0x50); // P
		expect(bytes[1]).toBe(0x4b); // K
		const text = new TextDecoder().decode(bytes);
		expect(text).toContain("xl/workbook.xml");
		expect(text).toContain("Trial Balance");
		expect(text).toContain("BankStatement");
		// Stored (uncompressed) entries: sheet XML is readable as-is.
		expect(text).toContain("Card sale");
	});
});

describe("backup schedule", () => {
	const day = 86400000;
	const base = { backupFolder: "D:/OneDrive/POS", backupKeep: 7 };
	it("is due only when scheduled, foldered and interval elapsed", () => {
		expect(backupDue({ ...base, backupSchedule: "off" }, 10 * day)).toBe(false);
		expect(backupDue({ backupSchedule: "daily" }, 10 * day)).toBe(false);
		expect(backupDue({ ...base, backupSchedule: "daily" }, 10 * day)).toBe(true);
		const last = new Date(10 * day).toISOString();
		expect(
			backupDue({ ...base, backupSchedule: "daily", backupLastAt: last }, 10 * day + day - 1),
		).toBe(false);
		expect(
			backupDue({ ...base, backupSchedule: "daily", backupLastAt: last }, 11 * day),
		).toBe(true);
		expect(
			backupDue({ ...base, backupSchedule: "weekly", backupLastAt: last }, 16 * day),
		).toBe(false);
		expect(
			backupDue({ ...base, backupSchedule: "weekly", backupLastAt: last }, 17 * day),
		).toBe(true);
	});
	it("status defaults for pre-Phase-4 settings", () => {
		expect(backupStatus({}, 0)).toEqual({
			schedule: "off", keep: 7, folder: "", lastAt: "", lastFile: "",
			lastKind: "", passwordSet: false, due: false,
		});
	});
});
