import { inventory } from "./records.mjs";
import { averageCosts, costOf } from "./inventoryCore.mjs";

// Cost pools live in inventoryCore (production runs move component cost
// into finished goods there); re-exported for existing callers.
export { averageCosts, costOf };

// Pure standalone (offline) reports over the local entry book.
//
// Conventions:
// - Money is summed in BigInt minor units at the book `precision` and only
//   converted back to a Number at the boundary, so totals never drift.
// - Quantities are handled in micro units (6 decimals), matching records.mjs.
// - Date ranges are inclusive yyyy-mm-dd strings; "" means unbounded.
// - Record field values are strings except Sale/Return numerics and the
//   derived Purchases `received` / `total` / `invoiceTotal` / `outstanding`.

const key = (value) => String(value ?? "").toLowerCase();
const inRange = (date, from, to) =>
	Boolean(date) && (!from || date >= from) && (!to || date <= to);

// Value (string or number) -> BigInt minor units. Blank/invalid counts as 0.
function minor(value, precision) {
	const n = Number(value ?? 0);
	return Number.isFinite(n) ? BigInt(Math.round(n * 10 ** precision)) : 0n;
}
// BigInt minor units -> Number rounded to precision.
function money(value, precision) {
	if (
		value > BigInt(Number.MAX_SAFE_INTEGER) ||
		value < BigInt(Number.MIN_SAFE_INTEGER)
	)
		throw Error(
			"Standalone: Report exceeds safe precision. Narrow the date range.",
		);
	return Number(value) / 10 ** precision;
}
// Base quantity -> BigInt micro units.
const micro = (value) => {
	const n = Number(value ?? 0);
	return Number.isFinite(n) ? BigInt(Math.round(n * 1e6)) : 0n;
};
// numerator / denominator rounded half away from zero (denominator > 0).
function divide(numerator, denominator) {
	const half = denominator / 2n;
	return numerator >= 0n
		? (numerator + half) / denominator
		: -((-numerator + half) / denominator);
}

export function expensesByAccount(entries, precision, from = "", to = "") {
	const accounts = new Map();
	for (const r of entries) {
		if (r.kind !== "Expenses" || !inRange(r.date, from, to)) continue;
		const account = String(r.account ?? "");
		const row = accounts.get(account) || { account, amount: 0n, count: 0 };
		row.amount += minor(r.amount, precision);
		row.count += 1;
		accounts.set(account, row);
	}
	return Array.from(accounts.values())
		.sort(
			(a, b) =>
				(b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0) ||
				a.account.localeCompare(b.account),
		)
		.map((row) => ({
			account: row.account,
			amount: money(row.amount, precision),
			count: row.count,
		}));
}

// Revenue excludes tax: a Sale contributes gross - discount, a Return
// subtracts the same. COGS values each sold/returned base quantity at the
// item's weighted-average purchase cost.
export function profitAndLoss(entries, precision, from = "", to = "") {
	const costs = averageCosts(entries, precision);
	let sales = 0n,
		refunds = 0n,
		cogs = 0n;
	for (const r of entries) {
		if (!["Sale", "Return"].includes(r.kind) || !inRange(r.date, from, to))
			continue;
		const sign = r.kind === "Sale" ? 1n : -1n;
		const revenue =
			minor(r.gross, precision) - minor(r.discount, precision);
		if (sign === 1n) sales += revenue;
		else refunds += revenue;
		for (const line of r.lines || [])
			cogs += sign * costOf(costs, line.item, micro(line.received));
	}
	// Rental charges post to Rental Income in the journal; count
	// them here too so P&L net profit matches the accounting page.
	// (Job/recurring charges are Sale entries, already in sales.)
	let rentalIncome = 0n;
	for (const r of entries)
		if (
			r.kind === "Rentals" &&
			r.status === "Returned" &&
			inRange(r.returnDate, from, to)
		)
			rentalIncome += minor(r.charges, precision);
	const expenses = expensesByAccount(entries, precision, from, to);
	const totalExpenses = expenses.reduce(
		(sum, row) => sum + minor(row.amount, precision),
		0n,
	);
	const netSales = sales - refunds;
	const grossProfit = netSales - cogs;
	return {
		sales: money(sales, precision),
		refunds: money(refunds, precision),
		netSales: money(netSales, precision),
		cogs: money(cogs, precision),
		grossProfit: money(grossProfit, precision),
		expensesByAccount: expenses.map(({ account, amount }) => ({
			account,
			amount,
		})),
		totalExpenses: money(totalExpenses, precision),
		rentalIncome: money(rentalIncome, precision),
		netProfit: money(grossProfit + rentalIncome - totalExpenses, precision),
	};
}

export function stockReport(entries, precision) {
	const costs = averageCosts(entries, precision);
	const masters = new Map();
	for (const r of entries)
		if (r.kind === "Items") masters.set(key(r.code), r);
	return inventory(entries)
		.Inventory.map((row) => {
			const master = masters.get(key(row.item));
			const parsed = Number(master?.reorderLevel);
			const reorderLevel =
				master?.reorderLevel != null &&
				String(master.reorderLevel).trim() !== "" &&
				Number.isFinite(parsed) &&
				parsed >= 0
					? parsed
					: null;
			const cost = costs.get(key(row.item));
			// Average cost per base unit, rounded to precision for display;
			// `value` below uses the exact rational cost instead.
			const avgCost =
				cost && cost.quantity > 0n
					? money(
							divide(cost.total * 1000000n, cost.quantity),
							precision,
						)
					: 0;
			return {
				item: row.item,
				name: row.name,
				unit: row.unit,
				barcode: row.barcode || "",
				quantity: row.quantity,
				avgCost,
				value: money(
					costOf(costs, row.item, micro(row.quantity)),
					precision,
				),
				reorderLevel,
				low: row.quantity <= (reorderLevel ?? 5),
			};
		})
		.sort(
			(a, b) =>
				String(a.name).localeCompare(String(b.name)) ||
				String(a.item).localeCompare(String(b.item)),
		);
}

// Ageing: payments (plus, for customers, credit cancelled by returns and,
// for suppliers, amounts paid at purchase) are allocated FIFO against the
// oldest unpaid documents. The opening balance is the oldest document and
// has no date, so any of it left unpaid lands in the 90+ bucket. Balances
// are signed: a negative balance is an advance and its ageing is all zero.
// Totals sum every party balance, advances included.
function ageing(documents, credits, today, precision) {
	const buckets = { current: 0n, d31_60: 0n, d61_90: 0n, over90: 0n };
	let remaining = credits;
	const ordered = documents
		.filter((doc) => doc.amount > 0n)
		.sort((a, b) => a.date.localeCompare(b.date));
	for (const doc of ordered) {
		let unpaid = doc.amount;
		if (remaining > 0n) {
			const applied = remaining < unpaid ? remaining : unpaid;
			unpaid -= applied;
			remaining -= applied;
		}
		if (!unpaid) continue;
		if (!doc.date) buckets.over90 += unpaid;
		else {
			const age = Math.round(
				(Date.parse(today + "T00:00:00Z") -
					Date.parse(doc.date + "T00:00:00Z")) /
					86400000,
			);
			if (!Number.isFinite(age) || age <= 30) buckets.current += unpaid;
			else if (age <= 60) buckets.d31_60 += unpaid;
			else if (age <= 90) buckets.d61_90 += unpaid;
			else buckets.over90 += unpaid;
		}
	}
	return {
		current: money(buckets.current, precision),
		d31_60: money(buckets.d31_60, precision),
		d61_90: money(buckets.d61_90, precision),
		over90: money(buckets.over90, precision),
	};
}

function localToday() {
	const now = new Date();
	const pad = (n) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function partyBalances(entries, precision, today = "") {
	const asOf = /^\d{4}-\d\d-\d\d$/.test(today || "") ? today : localToday();
	const customers = new Map(),
		suppliers = new Map();
	const party = (map, code, name) => {
		const token = key(code);
		if (!map.has(token))
			map.set(token, {
				code: String(code ?? ""),
				name: name || String(code ?? ""),
				opening: 0n,
				credit: 0n, // customers: net credit sales; suppliers: purchases
				paid: 0n, // suppliers only: paid at purchase
				returns: 0n, // suppliers only: purchase returns
				payments: 0n,
				returned: 0n, // customers only: credit cancelled by returns
				documents: [],
				active: false,
			});
		const row = map.get(token);
		if (name && row.name === row.code) row.name = name;
		return row;
	};
	for (const r of entries) {
		if (r.kind === "Customers" || r.kind === "Suppliers") {
			const row = party(
				r.kind === "Customers" ? customers : suppliers,
				r.code,
				r.name,
			);
			row.opening = minor(r.openingBalance, precision);
			if (row.opening) {
				row.active = true;
				row.documents.push({ date: "", amount: row.opening });
			}
		} else if (r.kind === "Sale" || r.kind === "Return") {
			const balance = minor(r.balance, precision);
			if (!balance || !r.customerCode) continue;
			const row = party(customers, r.customerCode, r.customer);
			row.active = true;
			if (r.kind === "Sale") {
				row.credit += balance;
				row.documents.push({ date: r.date || "", amount: balance });
			} else {
				row.credit -= balance;
				row.returned += balance;
			}
		} else if (r.kind === "Purchases" && r.invoiceTotal != null) {
			// Only the first line of a purchase invoice carries invoiceTotal
			// (and the invoice's paid amount).
			const row = party(suppliers, r.supplier);
			const total = minor(r.invoiceTotal, precision);
			row.active = true;
			row.credit += total;
			row.paid += minor(r.paid, precision);
			row.documents.push({ date: r.date || "", amount: total });
		} else if (r.kind === "PurchaseReturns" && r.invoiceTotal != null) {
			const row = party(suppliers, r.supplier);
			row.active = true;
			row.returns += minor(r.invoiceTotal, precision);
		} else if (r.kind === "Payments") {
			const row = party(
				r.partyType === "Supplier" ? suppliers : customers,
				r.party,
			);
			row.active = true;
			row.payments += minor(r.amount, precision);
		} else if (
			r.kind === "Rentals" &&
			r.status === "Returned" &&
			r.payMethod === "Credit" &&
			minor(r.extraDue, precision)
		) {
			// Rental charges left on khata at return are receivable,
			// exactly like a credit sale balance.
			const row = party(customers, r.customer);
			row.active = true;
			row.credit += minor(r.extraDue, precision);
			row.documents.push({
				date: r.returnDate || "",
				amount: minor(r.extraDue, precision),
			});
		} else if (
			r.kind === "Layaway" &&
			r.resolution === "Credit" &&
			["Cancelled", "Completed"].includes(r.status)
		) {
			// Deposit converted to khata credit reduces what the
			// customer owes, like a payment (excess only when the
			// layaway completed into a sale).
			let spent = 0n;
			if (r.status === "Completed")
				for (const e of entries)
					if (
						(e.kind === "Sale" || e.kind === "Return") &&
						e.layawayRef === r.reference
					)
						spent +=
							(e.kind === "Sale" ? 1n : -1n) *
							minor(e.layawayAmount, precision);
			const credit = minor(r.deposit, precision) - spent;
			if (credit > 0n) {
				const row = party(customers, r.customer);
				row.active = true;
				row.payments += credit;
			}
		}
	}
	const finish = (map, shape) =>
		Array.from(map.values())
			.filter((row) => row.active)
			.sort(
				(a, b) =>
					a.name.localeCompare(b.name) ||
					a.code.localeCompare(b.code),
			)
			.map((row) => shape(row));
	const customerRows = finish(customers, (row) => {
		const balance = row.opening + row.credit - row.payments;
		return {
			code: row.code,
			name: row.name,
			opening: money(row.opening, precision),
			creditSales: money(row.credit, precision),
			payments: money(row.payments, precision),
			balance: money(balance, precision),
			ageing: ageing(
				row.documents,
				row.payments +
					row.returned +
					(row.opening < 0n ? -row.opening : 0n),
				asOf,
				precision,
			),
		};
	});
	const supplierRows = finish(suppliers, (row) => {
		const balance =
			row.opening + row.credit - row.returns - row.paid - row.payments;
		return {
			code: row.code,
			name: row.name,
			opening: money(row.opening, precision),
			purchases: money(row.credit, precision),
			returns: money(row.returns, precision),
			paid: money(row.paid, precision),
			payments: money(row.payments, precision),
			balance: money(balance, precision),
			ageing: ageing(
				row.documents,
				row.paid +
					row.returns +
					row.payments +
					(row.opening < 0n ? -row.opening : 0n),
				asOf,
				precision,
			),
		};
	});
	const total = (rows) =>
		money(
			rows.reduce((sum, row) => sum + minor(row.balance, precision), 0n),
			precision,
		);
	return {
		customers: customerRows,
		suppliers: supplierRows,
		totalReceivables: total(customerRows),
		totalPayables: total(supplierRows),
	};
}

export function salesByItem(entries, precision, from = "", to = "") {
	const items = new Map();
	for (const r of entries) {
		if (!["Sale", "Return"].includes(r.kind) || !inRange(r.date, from, to))
			continue;
		const sign = r.kind === "Sale" ? 1n : -1n;
		for (const line of r.lines || []) {
			const token = key(line.item);
			const row = items.get(token) || {
				item: line.item,
				name: line.name || line.item,
				quantity: 0n,
				revenue: 0n,
			};
			row.quantity += sign * micro(line.received);
			row.revenue += sign * minor(line.amount, precision);
			items.set(token, row);
		}
	}
	return Array.from(items.values())
		.sort(
			(a, b) =>
				(b.revenue > a.revenue ? 1 : b.revenue < a.revenue ? -1 : 0) ||
				String(a.name).localeCompare(String(b.name)),
		)
		.map((row) => ({
			item: row.item,
			name: row.name,
			quantity: Number(row.quantity) / 1e6,
			revenue: money(row.revenue, precision),
		}));
}

export function taxSummary(entries, precision, from = "", to = "") {
	let outputTax = 0n,
		inputTax = 0n,
		recorded = false;
	for (const r of entries) {
		if (!inRange(r.date, from, to)) continue;
		if (r.kind === "Sale" || r.kind === "Return")
			outputTax +=
				(r.kind === "Sale" ? 1n : -1n) * minor(r.tax, precision);
		else if (r.kind === "Purchases" && r.tax) {
			// Input tax is the tax amount included in the purchase line
			// total, entered per line on the Purchases register.
			recorded = true;
			inputTax += minor(r.tax, precision);
		}
	}
	const output = money(outputTax, precision);
	if (!recorded)
		return {
			outputTax: output,
			inputTax: null,
			netTax: output,
			note: "No input tax recorded on purchases in this range, so net tax equals output tax on sales less returns. Enter the tax included in each purchase line total to claim it.",
		};
	const input = money(inputTax, precision);
	return {
		outputTax: output,
		inputTax: input,
		netTax: money(outputTax - inputTax, precision),
		note: "Input tax is the tax included in purchase line totals. A negative net tax is a refund/credit carried forward.",
	};
}

// Branch-wise sales: sales/returns grouped by the branch tag recorded
// on the receipt (Settings default branch, or the branch chosen in
// Billing). Untagged sales group under "" so the rows always sum to
// the consolidated totals; purchases by branch are shown alongside.
export function branchSales(entries, precision, from = "", to = "") {
	const branches = new Map();
	const row = (branch) => {
		const token = key(branch);
		if (!branches.has(token))
			branches.set(token, {
				branch: branch || "",
				sales: 0n,
				returns: 0n,
				tax: 0n,
				discount: 0n,
				credit: 0n,
				purchases: 0n,
				count: 0,
			});
		return branches.get(token);
	};
	for (const r of entries) {
		if (!inRange(r.date, from, to)) continue;
		if (r.kind === "Sale" || r.kind === "Return") {
			const target = row(r.branch || "");
			const sign = r.kind === "Sale" ? 1n : -1n;
			if (sign === 1n) {
				target.sales += minor(r.total, precision);
				target.count += 1;
			} else target.returns += minor(r.total, precision);
			target.tax += sign * minor(r.tax, precision);
			target.discount += sign * minor(r.discount, precision);
			target.credit += sign * minor(r.balance, precision);
		} else if (r.kind === "Purchases" && r.invoiceTotal != null) {
			// Invoice-level branch/paid live on the first line only.
			row(r.branch || "").purchases += minor(r.invoiceTotal, precision);
		}
	}
	return [...branches.values()]
		.sort((a, b) => a.branch.localeCompare(b.branch))
		.map((target) => ({
			branch: target.branch,
			sales: money(target.sales, precision),
			returns: money(target.returns, precision),
			netSales: money(target.sales - target.returns, precision),
			tax: money(target.tax, precision),
			discount: money(target.discount, precision),
			credit: money(target.credit, precision),
			purchases: money(target.purchases, precision),
			count: target.count,
		}));
}

export function dailySales(entries, precision, days, today = "") {
	const asOf = /^\d{4}-\d\d-\d\d$/.test(today || "") ? today : localToday();
	const count = Math.max(1, Math.floor(Number(days)) || 1);
	const end = Date.parse(asOf + "T00:00:00Z");
	const rows = [];
	const byDate = new Map();
	for (let i = count - 1; i >= 0; i--) {
		const date = new Date(end - i * 86400000).toISOString().slice(0, 10);
		const row = { date, sales: 0n, returns: 0n };
		rows.push(row);
		byDate.set(date, row);
	}
	for (const r of entries) {
		const row = byDate.get(r.date);
		if (!row) continue;
		if (r.kind === "Sale") row.sales += minor(r.total, precision);
		else if (r.kind === "Return") row.returns += minor(r.total, precision);
	}
	return rows.map((row) => ({
		date: row.date,
		sales: money(row.sales, precision),
		net: money(row.sales - row.returns, precision),
	}));
}

// rows: array of objects; columns: [{key, label}] or an array of keys.
// Text cells starting with a spreadsheet formula character are prefixed
// with an apostrophe so downloaded reports cannot execute as formulas.
export function toCsv(rows, columns) {
	const cols = (columns || []).map((column) =>
		typeof column === "string"
			? { key: column, label: column }
			: { key: column.key, label: column.label ?? column.key },
	);
	const cell = (value) => {
		if (value == null) return "";
		let text = String(value);
		if (typeof value === "string" && /^[=+\-@\t\r]/.test(text))
			text = "'" + text;
		return /[",\n\r]/.test(text)
			? '"' + text.replaceAll('"', '""') + '"'
			: text;
	};
	const lines = [cols.map((column) => cell(column.label)).join(",")];
	for (const row of rows || [])
		lines.push(cols.map((column) => cell(row?.[column.key])).join(","));
	return lines.join("\n") + "\n";
}
