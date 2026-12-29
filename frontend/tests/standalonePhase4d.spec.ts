import { describe, expect, it } from "vitest";
import { applyRows } from "../src/offline/terminal/records.mjs";
import { bill } from "../src/offline/terminal/billing.mjs";
import {
	accountBalances,
	balanceSheet,
	journalEntries,
	trialBalance,
} from "../src/offline/terminal/accounting.mjs";
import {
	accessibleModules,
	canSaveKind,
	effectivePermissions,
	normalizePermissions,
} from "../src/offline/terminal/permissions.mjs";
import {
	assetRegister,
	budgetVsActual,
	depreciationRun,
	depreciationSchedule,
	payrollCalc,
	payrollDue,
	payrollPreview,
	salesTargetProgress,
} from "../src/offline/terminal/backoffice.mjs";
import { standalone } from "../src/offline/terminal/standalone.mjs";
import { recordsForERP } from "../src/offline/terminal/erpLink.mjs";

// Phase 4D: advanced permissions, HR/payroll, fixed assets and
// budgets/targets. Money is checked through the derived journal
// (trial balance + balance sheet) like the earlier slices.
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
	maxCashierDiscountPercent: 10,
	cashierCanRefund: false,
	monthlySalesTarget: 500000,
};
const admin = { id: "a1", name: "Admin", role: "admin" };
const cashier = { id: "c1", name: "Cashier", role: "cashier" };
const at = (day: number, hour = 10) => Date.UTC(2026, 0, day, hour);
const options = { cashMethod: "Cash", bankMethod: "Bank transfer" };

function freshBook(extraSettings: Record<string, any> = {}) {
	const cfg = { ...settings, ...extraSettings };
	const localState = { id: "co1", settings: cfg };
	let book: any = { company: "co1", revision: 0, entries: [] };
	const add = (kind: string, rows: any[], update = false) => {
		book = applyRows(
			book,
			{ kind, rows, update },
			localState,
			admin,
			at(1),
		);
		return book;
	};
	const act = (data: any, user: any = admin, when = at(5)) => {
		const result: any = bill(
			book,
			{ revision: book.revision, ...data },
			localState,
			user,
			when,
		);
		book = {
			company: "co1",
			revision: result.revision,
			entries: result.entries,
		};
		return result;
	};
	add("Items", [{ code: "TEA", name: "Tea", unit: "Pc" }]);
	add("Prices", [{ list: "Retail", item: "TEA", unit: "Pc", rate: "1000" }]);
	add("Opening", [
		{
			reference: "O1",
			date: "2026-01-01",
			item: "TEA",
			unit: "Pc",
			quantity: "50",
		},
	]);
	return { cfg, localState, add, act, book: () => book };
}
const balanced = (entries: any[]) => {
	expect(trialBalance(entries, 2, options).balanced).toBe(true);
	expect(balanceSheet(entries, 2, options).balanced).toBe(true);
};
const account = (entries: any[], name: string) =>
	accountBalances(entries, 2, options).find((row: any) => row.name === name)
		?.balance;

describe("permission matrix defaults and resolution", () => {
	it("admin is full access; a cashier without a matrix keeps legacy behaviour", () => {
		expect(accessibleModules(admin, settings)).toContain("accounting");
		const perms = effectivePermissions(cashier, settings);
		expect(perms.modules).toEqual(["billing", "quotations"]);
		// Discount/refund follow the store settings exactly.
		expect(perms.maxDiscountPercent).toBe(10);
		expect(perms.refund).toBe(false);
		expect(
			effectivePermissions(cashier, {
				...settings,
				cashierCanRefund: true,
			}).refund,
		).toBe(true);
		expect(accessibleModules(cashier, settings)).toEqual([
			"billing",
			"quotations",
		]);
		expect(canSaveKind(cashier, settings, "Items")).toBe(false);
		expect(canSaveKind(cashier, settings, "Quotes")).toBe(true);
	});

	it("stored matrix overrides per user; reports/settings need their flags too", () => {
		const user = {
			...cashier,
			permissions: normalizePermissions({
				modules: [
					"billing",
					"inventory",
					"reports",
					"settings",
					"bogus",
				],
				maxDiscountPercent: 25,
				refund: true,
				editPrices: false,
				viewReports: true,
				changeSettings: false,
			}),
		};
		const perms = effectivePermissions(user, settings);
		expect(perms.maxDiscountPercent).toBe(25);
		expect(perms.refund).toBe(true);
		expect(accessibleModules(user, settings)).toEqual([
			"billing",
			"inventory",
			"reports",
		]);
		// Inventory without edit-prices cannot save Prices.
		expect(canSaveKind(user, settings, "Items")).toBe(true);
		expect(canSaveKind(user, settings, "Prices")).toBe(false);
		const priced = {
			...user,
			permissions: { ...user.permissions, editPrices: true },
		};
		expect(canSaveKind(priced, settings, "Prices")).toBe(true);
	});

	it("billing enforces the per-user discount limit and refund flag", () => {
		const { act } = freshBook();
		const sale = (discount: string, extra: any = {}) => ({
			sale: {
				customer: "",
				lines: [{ item: "TEA", unit: "Pc", quantity: "1" }],
				discount,
				percent: true,
				tax: "0",
				cash: "1000",
				bank: "0",
				credit: false,
				...extra,
			},
		});
		// Store limit is 10%: 20% is refused for a default cashier…
		expect(() => act(sale("20"), cashier)).toThrow(
			/above your limit \(10%\)/,
		);
		// …but manager PIN approval still bypasses it.
		expect(
			act(sale("20", { adminApproved: true }), cashier).receipt,
		).toBeTruthy();
		// A cashier granted 25% needs no approval at 20%.
		const trusted = {
			...cashier,
			permissions: { modules: ["billing"], maxDiscountPercent: 25 },
		};
		expect(act(sale("20"), trusted).receipt).toBeTruthy();
		// Refund: default cashier refused, matrix-granted cashier allowed.
		const sold = act(sale("0"), admin).receipt;
		const refund = {
			refund: {
				original: sold.reference,
				reason: "Damaged",
				quantities: ["1"],
			},
		};
		expect(() => act(refund, cashier)).toThrow(/Administrator access/);
		const refunder = {
			...cashier,
			permissions: { modules: ["billing"], refund: true },
		};
		expect(act(refund, refunder).receipt.kind).toBe("Return");
	});
});

describe("permission enforcement in standalone ops", () => {
	function host() {
		let workspace: any = null;
		let book: any = { company: "", revision: 0, entries: [] };
		let counter = 0;
		const app = standalone({
			load: async () =>
				workspace
					? { revision: workspace.revision, value: workspace.value }
					: null,
			save: async (revision: number, value: any) => {
				workspace = {
					revision: revision + 1,
					value: structuredClone(value),
				};
			},
			readBook: async () => structuredClone(book),
			writeBook: async (next: any) => {
				book = structuredClone(next);
			},
			eraseAll: async () => {
				workspace = null;
				book = { company: "", revision: 0, entries: [] };
			},
			createPin: async (pin: string) => ({ salt: "s", hash: pin }),
			verifyPin: async (pin: string, stored: any) => stored.hash === pin,
			generate: () => "id-" + ++counter,
			now: () => at(5),
		});
		return { run: app.run, book: () => book };
	}
	const setupSettings = {
		company: "Test Store",
		warehouse: "Main Store",
		priceList: "Retail",
		customer: "Walk-In",
		currency: "PKR",
		precision: 2,
		timezone: "Asia/Karachi",
		cash: "Cash",
		bank: "Bank transfer",
		maxCashierDiscountPercent: 10,
	};

	it("cashier is denied settings/erase/records but can bill; grants open exactly their ops", async () => {
		const { run } = host();
		const adminView: any = await run({
			op: "setup",
			name: "Admin",
			pin: "123456",
			settings: setupSettings,
		});
		expect(adminView.account.permissions.erase).toBe(true);
		await run({ op: "add", name: "Cashier", pin: "654321" });
		const staff: any = await run({ op: "records" });
		expect(staff.entries).toEqual([]);
		await run({
			op: "records",
			kind: "Items",
			revision: 0,
			rows: [{ code: "TEA", name: "Tea", unit: "Pc" }],
		});
		await run({
			op: "records",
			kind: "Prices",
			revision: 1,
			rows: [{ list: "Retail", item: "TEA", unit: "Pc", rate: "1000" }],
		});
		await run({
			op: "records",
			kind: "Opening",
			revision: 2,
			rows: [
				{
					reference: "O1",
					date: "2026-01-01",
					item: "TEA",
					unit: "Pc",
					quantity: "10",
				},
			],
		});
		const users: any = await run({
			op: "settings",
			settings: setupSettings,
		});
		const cashierId = users.users.find((u: any) => u.role === "cashier").id;
		await run({ op: "lock" });
		const cashierView: any = await run({
			op: "unlock",
			id: cashierId,
			pin: "654321",
		});
		expect(cashierView.account.permissions.modules).toEqual([
			"billing",
			"quotations",
		]);
		expect(cashierView.users).toEqual([]);
		// Denied: records read/write, settings, erase, staff, export, drawer.
		await expect(run({ op: "records" })).rejects.toThrow(
			/Administrator access required/,
		);
		await expect(
			run({
				op: "records",
				kind: "Items",
				revision: 3,
				rows: [{ code: "X", name: "X", unit: "Pc" }],
			}),
		).rejects.toThrow(/Administrator access required to save Items/);
		await expect(
			run({ op: "settings", settings: setupSettings }),
		).rejects.toThrow(/settings permission/);
		await expect(
			run({ op: "eraseStore", companyName: "Test Store", pin: "123456" }),
		).rejects.toThrow(/erase permission/);
		await expect(
			run({ op: "add", name: "Other", pin: "111111" }),
		).rejects.toThrow(/staff permission/);
		await expect(run({ op: "drawer" })).rejects.toThrow(/Shift module access/);
		// Allowed: billing read + sale.
		const billing: any = await run({ op: "billing" });
		const sold: any = await run({
			op: "billing",
			revision: billing.revision,
			sale: {
				customer: "",
				lines: [{ item: "TEA", unit: "Pc", quantity: "1" }],
				discount: "0",
				percent: false,
				tax: "0",
				cash: "1000",
				bank: "0",
				credit: false,
			},
		});
		expect(sold.receipt.total).toBe(1000);
		// Admin grants Inventory + HR (no edit-prices, no settings).
		await run({ op: "lock" });
		const adminId = users.users.find((u: any) => u.role === "admin").id;
		await run({ op: "unlock", id: adminId, pin: "123456" });
		await run({
			op: "permissions",
			id: cashierId,
			permissions: {
				modules: ["billing", "quotations", "inventory", "hr"],
				maxDiscountPercent: null,
				refund: null,
				editPrices: false,
			},
		});
		await run({ op: "lock" });
		await run({ op: "unlock", id: cashierId, pin: "654321" });
		const bookNow: any = await run({ op: "records" });
		const saved: any = await run({
			op: "records",
			kind: "Employees",
			revision: bookNow.revision,
			rows: [
				{
					code: "E1",
					name: "Ali",
					salary: "60000",
					joinDate: "2025-06-01",
					status: "Active",
				},
			],
		});
		expect(saved.entries.some((r: any) => r.kind === "Employees")).toBe(
			true,
		);
		// Prices still denied without edit-prices; settings still denied.
		await expect(
			run({
				op: "records",
				kind: "Prices",
				revision: saved.revision,
				rows: [
					{ list: "Retail", item: "TEA", unit: "Pc", rate: "900" },
				],
			}),
		).rejects.toThrow(/Administrator access required to save Prices/);
		await expect(
			run({ op: "settings", settings: setupSettings }),
		).rejects.toThrow(/settings permission/);
	});
});

describe("HR and payroll", () => {
	it("payroll math: absent + half deduction, overtime/bonus, exact net", () => {
		// Jan has 31 days: 1.5 days of 60000 = 2903.23 deduction.
		const calc = payrollCalc(
			{
				salary: "60000",
				absentDays: 1.5,
				overtime: "2000",
				bonus: "1000",
			},
			"2026-01",
			2,
		);
		expect(calc.deduction).toBe(2903.23);
		expect(calc.net).toBe(60096.77);
	});

	it("attendance drives the run; journal posts Salaries Expense vs Payable/Cash", () => {
		const { add, book } = freshBook();
		add("Employees", [
			{
				code: "E1",
				name: "Ali",
				phone: "03001234567",
				cnic: "35202-1234567-1",
				designation: "Cashier",
				salary: "60000",
				joinDate: "2025-06-01",
				status: "Active",
			},
			{
				code: "E2",
				name: "Sara",
				salary: "45000",
				joinDate: "2025-09-01",
				status: "Active",
			},
		]);
		add("Attendance", [
			{
				reference: "A1",
				date: "2026-01-05",
				employee: "E1",
				status: "Absent",
			},
			{
				reference: "A2",
				date: "2026-01-06",
				employee: "E1",
				status: "Half",
			},
			{
				reference: "A3",
				date: "2026-01-06",
				employee: "E2",
				status: "Leave",
			},
		]);
		// Correcting attendance for the same employee + date replaces it.
		add(
			"Attendance",
			[
				{
					reference: "A2",
					date: "2026-01-06",
					employee: "E1",
					status: "Present",
				},
			],
			true,
		);
		const preview = payrollPreview(book().entries, "2026-01", 2, {
			E1: { overtime: "2000", bonus: "1000" },
		});
		expect(preview[0].absentDays).toBe(1);
		expect(preview[0].deduction).toBe(1935.48);
		expect(preview[0].net).toBe(61064.52);
		expect(preview[1].net).toBe(45000); // paid leave
		expect(payrollDue(book().entries, "2026-02-03", 2)?.month).toBe(
			"2026-01",
		);
		add("Payroll", [
			{
				reference: "PAYROLL-2026-01-E1",
				date: "2026-01-31",
				employee: "E1",
				month: "2026-01",
				salary: "60000",
				absentDays: "1",
				deduction: "1935.48",
				overtime: "2000",
				bonus: "1000",
				net: "61064.52",
				method: "Payable",
				status: "Payable",
			},
			{
				reference: "PAYROLL-2026-01-E2",
				date: "2026-01-31",
				employee: "E2",
				month: "2026-01",
				salary: "45000",
				absentDays: "0",
				deduction: "0",
				overtime: "0",
				bonus: "0",
				net: "45000",
				method: "Cash",
				status: "Paid",
			},
		]);
		expect(account(book().entries, "Salaries Expense")).toBe(106064.52);
		expect(account(book().entries, "Salaries Payable")).toBe(-61064.52);
		expect(account(book().entries, "Cash in Hand")).toBe(-45000);
		balanced(book().entries);
		// Append-only + one payslip per employee/month + net equation.
		expect(() =>
			add("Payroll", [
				{
					reference: "P-again",
					date: "2026-02-01",
					employee: "E1",
					month: "2026-01",
					salary: "60000",
					absentDays: "0",
					deduction: "0",
					overtime: "0",
					bonus: "0",
					net: "60000",
					method: "Cash",
					status: "Paid",
				},
			]),
		).toThrow(/already run/);
		expect(() =>
			add("Payroll", [
				{
					reference: "P-bad",
					date: "2026-02-28",
					employee: "E1",
					month: "2026-02",
					salary: "60000",
					absentDays: "0",
					deduction: "0",
					overtime: "0",
					bonus: "0",
					net: "1",
					method: "Cash",
					status: "Paid",
				},
			]),
		).toThrow(/Net must equal/);
		// HR kinds never reach ERPNext.
		const erp = recordsForERP(book(), [admin]);
		expect(
			erp.some((r: any) =>
				["Employees", "Attendance", "Payroll"].includes(r.kind),
			),
		).toBe(false);
	});
});

describe("fixed assets and depreciation", () => {
	it("straight-line schedule is exact, book value tracks, disposal posts gain", () => {
		const { add, book } = freshBook();
		add("Assets", [
			{
				code: "AST1",
				name: "Freezer",
				purchaseDate: "2026-01-10",
				cost: "100000",
				salvage: "10000",
				lifeMonths: "7",
				account: "Fixed Assets",
				method: "Cash",
				status: "Active",
			},
		]);
		const asset = book().entries.find((r: any) => r.kind === "Assets");
		const schedule = depreciationSchedule(asset, 2);
		expect(schedule).toHaveLength(7);
		expect(schedule[0].month).toBe("2026-01");
		expect(
			schedule.reduce((sum: number, r: any) => sum + r.amount, 0),
		).toBeCloseTo(90000, 2);
		expect(schedule[6].bookValue).toBe(10000);
		expect(account(book().entries, "Fixed Assets")).toBe(100000);
		expect(account(book().entries, "Cash in Hand")).toBe(-100000);
		// Run Jan + Feb; wrong amount and double-run are refused.
		const run = depreciationRun(book().entries, "2026-01", 2);
		expect(run[0].amountText).toBe("12857.14");
		expect(() =>
			add("Depreciation", [
				{
					reference: "DEP-bad",
					date: "2026-01-31",
					asset: "AST1",
					month: "2026-01",
					amount: "1",
				},
			]),
		).toThrow(/straight-line/);
		add("Depreciation", [
			{
				reference: "DEP-2026-01-AST1",
				date: "2026-01-31",
				asset: "AST1",
				month: "2026-01",
				amount: run[0].amountText,
			},
		]);
		expect(depreciationRun(book().entries, "2026-01", 2)).toEqual([]);
		const feb = depreciationRun(book().entries, "2026-02", 2);
		add("Depreciation", [
			{
				reference: "DEP-2026-02-AST1",
				date: "2026-02-28",
				asset: "AST1",
				month: "2026-02",
				amount: feb[0].amountText,
			},
		]);
		const register = assetRegister(book().entries, 2);
		expect(register[0].accumulated).toBe(25714.29);
		expect(register[0].bookValue).toBe(74285.71);
		expect(account(book().entries, "Depreciation Expense")).toBe(25714.29);
		expect(account(book().entries, "Accumulated Depreciation")).toBe(
			-25714.29,
		);
		balanced(book().entries);
		// Cost locks after depreciation.
		expect(() =>
			add("Assets", [{ ...asset, cost: "90000" }], true),
		).toThrow(/locks after depreciation/);
		// Dispose above book value: gain posts, asset accounts clear.
		add("AssetDisposals", [
			{
				reference: "DISP-AST1",
				date: "2026-03-15",
				asset: "AST1",
				proceeds: "80000",
				method: "Cash",
			},
		]);
		expect(account(book().entries, "Fixed Assets")).toBe(0);
		expect(account(book().entries, "Accumulated Depreciation")).toBe(0);
		expect(account(book().entries, "Gain on Asset Disposal")).toBe(
			-5714.29,
		);
		expect(assetRegister(book().entries, 2)[0].status).toBe("Disposed");
		balanced(book().entries);
		const erp = recordsForERP(book(), [admin]);
		expect(
			erp.some((r: any) =>
				["Assets", "Depreciation", "AssetDisposals"].includes(r.kind),
			),
		).toBe(false);
	});

	it("disposal below book value posts a loss; Opening/Payable purchases post correctly", () => {
		const { add, book } = freshBook();
		add("Assets", [
			{
				code: "AST9",
				name: "Old counter",
				purchaseDate: "2025-01-01",
				cost: "50000",
				salvage: "0",
				lifeMonths: "50",
				account: "Fixed Assets",
				method: "Opening",
				status: "Active",
			},
		]);
		expect(account(book().entries, "Opening Balance Equity")).toBe(-50000);
		add("AssetDisposals", [
			{
				reference: "DISP-AST9",
				date: "2026-01-20",
				asset: "AST9",
				proceeds: "30000",
				method: "Bank transfer",
			},
		]);
		expect(account(book().entries, "Loss on Asset Disposal")).toBe(20000);
		expect(account(book().entries, "Bank")).toBe(30000);
		balanced(book().entries);
	});
});

describe("budgets and sales target", () => {
	it("budget vs actual from the journal, variance and over flag", () => {
		const { add, act, book } = freshBook();
		add("Expenses", [
			{
				reference: "EXP1",
				date: "2026-01-10",
				account: "Rent",
				amount: "40000",
				method: "Cash",
			},
			{
				reference: "EXP2",
				date: "2026-01-20",
				account: "Rent",
				amount: "5000",
				method: "Cash",
			},
			{
				reference: "EXP3",
				date: "2026-02-01",
				account: "Rent",
				amount: "99000",
				method: "Cash",
			},
		]);
		add("Budgets", [
			{
				reference: "B1",
				month: "2026-01",
				account: "Rent",
				amount: "42000",
			},
			{
				reference: "B2",
				month: "2026-01",
				account: "Salaries Expense",
				amount: "60000",
			},
		]);
		// Saving the same month + account updates the budget.
		add(
			"Budgets",
			[
				{
					reference: "B1",
					month: "2026-01",
					account: "Rent",
					amount: "45000",
				},
			],
			true,
		);
		const rows = budgetVsActual(
			book().entries,
			journalEntries(book().entries, 2, options),
			"2026-01",
			2,
		);
		const rent = rows.find((r: any) => r.account === "Rent");
		expect(rent.budget).toBe(45000);
		expect(rent.actual).toBe(45000);
		expect(rent.variance).toBe(0);
		expect(rent.over).toBe(false);
		const salaries = rows.find(
			(r: any) => r.account === "Salaries Expense",
		);
		expect(salaries.actual).toBe(0);
		expect(salaries.percentUsed).toBe(0);
		// Unknown budget account is refused.
		expect(() =>
			add("Budgets", [
				{
					reference: "B3",
					month: "2026-01",
					account: "Nope",
					amount: "1",
				},
			]),
		).toThrow(/Unknown budget account/);
		// Sales target progress nets returns.
		act({
			sale: {
				customer: "",
				lines: [{ item: "TEA", unit: "Pc", quantity: "10" }],
				discount: "0",
				percent: false,
				tax: "0",
				cash: "10000",
				bank: "0",
				credit: false,
			},
		});
		const progress = salesTargetProgress(
			book().entries,
			"2026-01",
			50000,
			2,
		);
		expect(progress.actual).toBe(10000);
		expect(progress.percent).toBe(20);
		expect(progress.remaining).toBe(40000);
		const erp = recordsForERP(book(), [admin]);
		expect(erp.some((r: any) => r.kind === "Budgets")).toBe(false);
	});
});
