// Phase 4D back office: HR/payroll, fixed assets & depreciation and
// budgets/targets. Pure derivations over the append-only entry book,
// like operations.mjs: balances and schedules are computed, never
// stored, so older backups gain these views automatically. Money is
// BigInt minor units at the book precision; record fields stay
// strings, dates stay YYYY-MM-DD and months stay YYYY-MM.
import { formatMinor, minorOf, moneyOf } from "./operations.mjs";

const key = (value) => String(value ?? "").toLowerCase();

export const isMonth = (value) =>
	/^\d{4}-(0[1-9]|1[0-2])$/.test(String(value ?? ""));
export const monthOf = (date) => String(date ?? "").slice(0, 7);
export function daysInMonth(month) {
	const [year, mon] = month.split("-").map(Number);
	return new Date(Date.UTC(year, mon, 0)).getUTCDate();
}
export function addMonthsToMonth(month, count) {
	const [year, mon] = month.split("-").map(Number);
	const date = new Date(Date.UTC(year, mon - 1 + count, 1));
	return date.toISOString().slice(0, 7);
}
export const monthDiff = (from, to) => {
	const [fy, fm] = from.split("-").map(Number);
	const [ty, tm] = to.split("-").map(Number);
	return (ty - fy) * 12 + (tm - fm);
};

// ---- HR / payroll ---------------------------------------------------
// Employees is an editable master. Attendance is one row per
// employee + date (Present/Absent/Leave/Half); Leave is paid, Absent
// deducts a full day and Half deducts half a day. Payroll is
// append-only, one payslip per employee + month, and posts
// Dr Salaries Expense / Cr Cash, Bank or Salaries Payable for the
// net amount (accounting.mjs).
export const attendanceStatuses = ["Present", "Absent", "Leave", "Half"];

export function employees(entries) {
	return entries.filter((r) => r.kind === "Employees");
}
export function attendanceSummary(entries, month) {
	const summary = new Map();
	for (const r of entries) {
		if (r.kind !== "Attendance" || monthOf(r.date) !== month) continue;
		const row = summary.get(key(r.employee)) || {
			employee: r.employee,
			present: 0,
			absent: 0,
			leave: 0,
			half: 0,
			absentDays: 0,
		};
		if (r.status === "Present") row.present++;
		else if (r.status === "Absent") {
			row.absent++;
			row.absentDays += 1;
		} else if (r.status === "Leave") row.leave++;
		else if (r.status === "Half") {
			row.half++;
			row.absentDays += 0.5;
		}
		summary.set(key(r.employee), row);
	}
	return summary;
}

// One payslip calculation. Deduction is absentDays × salary /
// days-in-month, rounded half-up in minor units; net is exact:
// salary − deduction + overtime + bonus (never below zero).
export function payrollCalc(
	{ salary, absentDays = 0, overtime = "0", bonus = "0" },
	month,
	precision,
) {
	const salaryMinor = minorOf(salary, precision);
	const days = daysInMonth(month);
	// absentDays may carry halves; work in half-days to stay exact.
	const halfDays = BigInt(Math.round(Number(absentDays) * 2));
	const deductionMinor =
		(salaryMinor * halfDays + BigInt(days)) / BigInt(days * 2);
	const overtimeMinor = minorOf(overtime, precision);
	const bonusMinor = minorOf(bonus, precision);
	let netMinor = salaryMinor - deductionMinor + overtimeMinor + bonusMinor;
	if (netMinor < 0n) netMinor = 0n;
	return {
		salaryMinor,
		deductionMinor,
		overtimeMinor,
		bonusMinor,
		netMinor,
		salary: moneyOf(salaryMinor, precision),
		deduction: moneyOf(deductionMinor, precision),
		overtime: moneyOf(overtimeMinor, precision),
		bonus: moneyOf(bonusMinor, precision),
		net: moneyOf(netMinor, precision),
	};
}

// Preview rows for a monthly payroll run: every Active employee who
// joined on/before the month end, with attendance-derived absent
// days and a flag when the month was already paid.
export function payrollPreview(entries, month, precision, extras = {}) {
	const attendance = attendanceSummary(entries, month);
	const paid = new Set(
		entries
			.filter((r) => r.kind === "Payroll" && r.month === month)
			.map((r) => key(r.employee)),
	);
	return employees(entries)
		.filter(
			(r) =>
				r.status !== "Inactive" &&
				(!r.joinDate || monthOf(r.joinDate) <= month),
		)
		.map((employee) => {
			const att = attendance.get(key(employee.code)) || {
				present: 0,
				absent: 0,
				leave: 0,
				half: 0,
				absentDays: 0,
			};
			const extra = extras[employee.code] || {};
			const calc = payrollCalc(
				{
					salary: employee.salary,
					absentDays: att.absentDays,
					overtime: extra.overtime || "0",
					bonus: extra.bonus || "0",
				},
				month,
				precision,
			);
			return {
				employee: employee.code,
				name: employee.name,
				designation: employee.designation || "",
				...att,
				...calc,
				alreadyPaid: paid.has(key(employee.code)),
			};
		});
}

export function payslips(entries, precision) {
	const names = new Map(employees(entries).map((r) => [key(r.code), r]));
	return entries
		.filter((r) => r.kind === "Payroll")
		.map((r) => ({
			...r,
			name: names.get(key(r.employee))?.name || r.employee,
			designation: names.get(key(r.employee))?.designation || "",
			netAmount: moneyOf(minorOf(r.net, precision), precision),
		}))
		.reverse();
}

// Dashboard hint: payroll is due when active employees exist and the
// previous month (or, from the 25th, the current month) has no
// payslips yet. Returns { month, employees, estimate } or null.
export function payrollDue(entries, today, precision) {
	const active = employees(entries).filter((r) => r.status !== "Inactive");
	if (!active.length || !today) return null;
	const current = monthOf(today);
	const candidates =
		Number(today.slice(8, 10)) >= 25
			? [addMonthsToMonth(current, -1), current]
			: [addMonthsToMonth(current, -1)];
	for (const month of candidates) {
		const due = payrollPreview(entries, month, precision).filter(
			(row) => !row.alreadyPaid,
		);
		if (due.length)
			return {
				month,
				employees: due.length,
				estimate: moneyOf(
					due.reduce((sum, row) => sum + row.netMinor, 0n),
					precision,
				),
			};
	}
	return null;
}

// ---- Fixed assets & depreciation ------------------------------------
// Assets is a register (cost, salvage, life in months, GL account).
// Buying posts Dr the asset account / Cr Cash, Bank, Accounts
// Payable or Opening Balance Equity (method "Opening" for assets
// owned before the book started). Depreciation is an append-only
// monthly run: straight line over the life, first charge in the
// purchase month, exact minor-unit schedule (cumulative rounding so
// the charges always sum to cost − salvage). Disposal is append-only
// and posts proceeds + accumulated depreciation against cost, with
// the difference to Gain/Loss on Asset Disposal (accounting.mjs).
export function depreciationSchedule(asset, precision) {
	const costMinor = minorOf(asset.cost, precision);
	const salvageMinor = minorOf(asset.salvage, precision);
	const depreciable = costMinor - salvageMinor;
	const life = Math.max(1, Number(asset.lifeMonths) || 1);
	const startMonth = monthOf(asset.purchaseDate);
	const rows = [];
	let charged = 0n;
	for (let index = 1; index <= life; index++) {
		// Cumulative target keeps the schedule exact to the paisa.
		const target =
			(depreciable * BigInt(index) * 2n + BigInt(life)) /
			BigInt(life * 2);
		const amount = target - charged;
		charged = target;
		rows.push({
			month: addMonthsToMonth(startMonth, index - 1),
			amountMinor: amount,
			amount: moneyOf(amount, precision),
			accumulated: moneyOf(charged, precision),
			bookValue: moneyOf(costMinor - charged, precision),
		});
	}
	return rows;
}

export function depreciationForMonth(asset, month, precision) {
	const row = depreciationSchedule(asset, precision).find(
		(r) => r.month === month,
	);
	return row ? row.amountMinor : 0n;
}

export function assetRegister(entries, precision) {
	const charged = new Map();
	for (const r of entries)
		if (r.kind === "Depreciation")
			charged.set(
				key(r.asset),
				(charged.get(key(r.asset)) || 0n) +
					minorOf(r.amount, precision),
			);
	const disposals = new Map(
		entries
			.filter((r) => r.kind === "AssetDisposals")
			.map((r) => [key(r.asset), r]),
	);
	return entries
		.filter((r) => r.kind === "Assets")
		.map((asset) => {
			const costMinor = minorOf(asset.cost, precision);
			const accumulatedMinor = charged.get(key(asset.code)) || 0n;
			const disposal = disposals.get(key(asset.code));
			const bookMinor = costMinor - accumulatedMinor;
			return {
				...asset,
				account: asset.account || "Fixed Assets",
				costAmount: moneyOf(costMinor, precision),
				accumulated: moneyOf(accumulatedMinor, precision),
				accumulatedMinor,
				bookValue: moneyOf(bookMinor, precision),
				bookValueMinor: bookMinor,
				disposed: Boolean(disposal),
				disposalDate: disposal?.date || "",
				proceeds: disposal
					? moneyOf(minorOf(disposal.proceeds, precision), precision)
					: 0,
				status: disposal ? "Disposed" : asset.status || "Active",
			};
		});
}

// Rows a depreciation run for `month` would post: active, undisposed
// (or disposed after the month), not already charged for the month,
// with a positive scheduled charge.
export function depreciationRun(entries, month, precision) {
	const done = new Set(
		entries
			.filter((r) => r.kind === "Depreciation" && r.month === month)
			.map((r) => key(r.asset)),
	);
	return assetRegister(entries, precision)
		.filter((asset) => !done.has(key(asset.code)))
		.filter(
			(asset) => !asset.disposed || monthOf(asset.disposalDate) > month,
		)
		.map((asset) => ({
			asset: asset.code,
			name: asset.name,
			month,
			amountMinor: depreciationForMonth(asset, month, precision),
		}))
		.filter((row) => row.amountMinor > 0n)
		.map((row) => ({
			...row,
			amount: moneyOf(row.amountMinor, precision),
			amountText: formatMinor(row.amountMinor, precision),
		}));
}

// ---- Budgets & targets ----------------------------------------------
// Budgets is one row per month + expense account. Actuals come from
// the derived journal (passed in so this module stays journal-free):
// debit − credit for the account inside the month, so expenses,
// payroll, depreciation and manual journals all count.
export function budgetVsActual(entries, journal, month, precision) {
	const actuals = new Map();
	for (const line of journal || []) {
		if (monthOf(line.date) !== month) continue;
		const id = key(line.account);
		actuals.set(
			id,
			(actuals.get(id) || 0n) +
				minorOf(line.debit, precision) -
				minorOf(line.credit, precision),
		);
	}
	return entries
		.filter((r) => r.kind === "Budgets" && r.month === month)
		.map((budget) => {
			const budgetMinor = minorOf(budget.amount, precision);
			const actualMinor = actuals.get(key(budget.account)) || 0n;
			const varianceMinor = budgetMinor - actualMinor;
			return {
				reference: budget.reference,
				month: budget.month,
				account: budget.account,
				budget: moneyOf(budgetMinor, precision),
				actual: moneyOf(actualMinor, precision),
				variance: moneyOf(varianceMinor, precision),
				percentUsed:
					budgetMinor > 0n
						? Math.round(
								(Number(actualMinor) / Number(budgetMinor)) *
									1000,
							) / 10
						: 0,
				over: varianceMinor < 0n,
			};
		})
		.sort((a, b) => a.account.localeCompare(b.account));
}

// Monthly sales target progress: net sales incl. tax (sales minus
// returns) inside the month against the Settings target.
export function salesTargetProgress(entries, month, target, precision) {
	let netMinor = 0n;
	for (const r of entries) {
		if (monthOf(r.date) !== month) continue;
		if (r.kind === "Sale") netMinor += minorOf(r.total, precision);
		else if (r.kind === "Return") netMinor -= minorOf(r.total, precision);
	}
	const targetMinor = minorOf(target, precision);
	return {
		month,
		actual: moneyOf(netMinor, precision),
		target: moneyOf(targetMinor, precision),
		remaining: moneyOf(
			targetMinor > netMinor ? targetMinor - netMinor : 0n,
			precision,
		),
		percent:
			targetMinor > 0n
				? Math.round((Number(netMinor) / Number(targetMinor)) * 1000) /
					10
				: 0,
	};
}
