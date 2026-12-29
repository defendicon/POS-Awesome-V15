import { seededAccounts } from "./records.mjs";
import { averageCosts, costOf } from "./reports.mjs";

// Derived double-entry accounting over the standalone entry book.
//
// There is no stored journal to migrate: every posting is recomputed by
// replaying the existing entries (sales, returns, purchases, payments,
// expenses, opening stock, adjustments, party opening balances), plus
// manual Journals vouchers and custom Accounts opening balances. Every
// derived voucher balances by construction, so total debits always equal
// total credits and the balance sheet balances. Money is summed in BigInt
// minor units at the book precision, like reports.mjs.
//
// Posting rules (amounts in minor units):
// - Sale:    Dr Cash/Bank/Wallet (paid part), Dr Accounts Receivable
//            (udhaar balance), Dr Discount Allowed; Cr Sales (gross),
//            Cr Tax Payable. Plus Dr Cost of Goods Sold, Cr Inventory at
//            weighted-average purchase cost (excluding input tax).
// - Return:  the mirror image, with gross debited to Sales Returns.
// - Purchase: Dr Inventory (line totals less input tax), Dr Input Tax
//            Receivable, Cr Accounts Payable (invoice total); then
//            Dr Accounts Payable, Cr Cash/Bank for the amount paid.
// - Purchase return: Dr Accounts Payable, Cr Inventory at line total.
// - Payments: customer receipt Dr Cash/Bank Cr Accounts Receivable;
//            supplier payment Dr Accounts Payable Cr Cash/Bank.
// - Expenses: Dr the named expense account, Cr Cash/Bank by method.
// - Opening stock / adjustments: Dr/Cr Inventory at average cost against
//   Opening Balance Equity / Stock Adjustment.
// - Party and custom-account opening balances post against Opening
//   Balance Equity. Shift open/close is a drawer count, not a posting.
// - Payroll: Dr Salaries Expense (net), Cr Cash/Bank or Salaries
//   Payable when method is Payable. Paying a payable later is a
//   manual journal (Dr Salaries Payable, Cr Cash/Bank).
// - Service jobs / recurring invoices are Sale entries tagged
//   serviceRef/recurringRef: like a sale, but gross credits Service
//   Income (job) instead of Sales. Online-order sales are ordinary
//   sales paid to Bank.
// - Rentals: deposit Dr Cash/Bank, Cr Rental Deposits at checkout;
//   at return Dr Rental Deposits (deposit) + Dr Cash/Bank/Receivable
//   (extra due), Cr Rental Income (charges), Cr Cash/Bank (refund).
//   Cancelling refunds the deposit the same way it was taken.
// - Fixed assets: purchase Dr the asset account, Cr Cash/Bank,
//   Accounts Payable (method Payable) or Opening Balance Equity
//   (method Opening, assets owned before the book). Depreciation
//   Dr Depreciation Expense, Cr Accumulated Depreciation. Disposal
//   Dr Cash/Bank (proceeds) + Dr Accumulated Depreciation, Cr the
//   asset account (cost), difference to Gain/Loss on Asset Disposal.

const key = (value) => String(value ?? "").toLowerCase();
const inRange = (date, from, to) =>
	Boolean(date) && (!from || date >= from) && (!to || date <= to);
function minor(value, precision) {
	const n = Number(value ?? 0);
	return Number.isFinite(n) ? BigInt(Math.round(n * 10 ** precision)) : 0n;
}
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
const micro = (value) => {
	const n = Number(value ?? 0);
	return Number.isFinite(n) ? BigInt(Math.round(n * 1e6)) : 0n;
};
const createdDate = (r) =>
	Number.isFinite(r?.created)
		? new Date(r.created).toISOString().slice(0, 10)
		: "";

// Which seeded cash/bank account a payment method name posts to. The
// configured cash/bank method names win; wallet names (JazzCash,
// Easypaisa, Raast) post to Mobile Wallet; anything else is Bank.
export function methodAccount(method, options = {}) {
	const name = String(method ?? "");
	if (/jazz|easypaisa|raast|wallet/i.test(name)) return "Mobile Wallet";
	if (options.cashMethod && key(name) === key(options.cashMethod))
		return "Cash in Hand";
	if (options.bankMethod && key(name) === key(options.bankMethod))
		return "Bank";
	return /cash/i.test(name) ? "Cash in Hand" : "Bank";
}

// Seeded accounts, then custom Accounts records, then expense account
// names seen on Expenses rows (auto-created as Expense accounts).
export function chartOfAccounts(entries) {
	const chart = seededAccounts.map((a) => ({ ...a, seeded: true }));
	const seen = new Set(chart.map((a) => key(a.name)));
	for (const r of entries) {
		if (r.kind === "Accounts" && r.name && !seen.has(key(r.name))) {
			seen.add(key(r.name));
			chart.push({
				code: r.code || "",
				name: r.name,
				type: r.type,
				group: r.group || r.type,
				seeded: false,
			});
		}
	}
	for (const r of entries) {
		if (r.kind === "Expenses" && r.account && !seen.has(key(r.account))) {
			seen.add(key(r.account));
			chart.push({
				code: "",
				name: r.account,
				type: "Expense",
				group: "Expenses",
				seeded: false,
			});
		}
	}
	return chart;
}

// Internal journal lines with BigInt debit/credit, in posting order.
function journalLines(entries, precision, options) {
	const costs = averageCosts(entries, precision);
	const lines = [];
	let seq = 0;
	const post = (r, account, debit, credit, narration) => {
		if (!debit && !credit) return;
		lines.push({
			seq: seq++,
			date: r.date || createdDate(r),
			reference: r.reference || r.code || "",
			kind: r.kind,
			account,
			debit,
			credit,
			narration,
			by: r.by || "",
		});
	};
	const m = (value) => minor(value, precision);
	const purchases = new Map();
	for (const r of entries) {
		if (["Purchases", "PurchaseReturns"].includes(r.kind)) {
			const id = key(r.supplier) + "|" + key(r.reference);
			if (!purchases.has(id)) purchases.set(id, []);
			purchases.get(id).push(r);
		}
	}
	const postedPurchases = new Set();
	// Layaway deposit spent by sales, for completed-layaway excess.
	const layawaySpent = new Map();
	for (const r of entries)
		if ((r.kind === "Sale" || r.kind === "Return") && r.layawayRef)
			layawaySpent.set(
				r.layawayRef,
				(layawaySpent.get(r.layawayRef) || 0n) +
					(r.kind === "Sale" ? 1n : -1n) * m(r.layawayAmount),
			);
	for (const r of entries) {
		if (r.kind === "Sale" || r.kind === "Return") {
			const sale = r.kind === "Sale";
			const gross = m(r.gross),
				discount = m(r.discount),
				tax = m(r.tax),
				bank = m(r.bank),
				balance = m(r.balance);
			const cashPaid = m(r.due) - balance;
			const who = r.customer ? " · " + r.customer : "";
			if (sale) {
				post(
					r,
					methodAccount(r.cashMethod, options),
					cashPaid,
					0n,
					"Sale" + who,
				);
				post(
					r,
					methodAccount(r.bankMethod, options),
					bank,
					0n,
					"Sale" + who,
				);
				post(
					r,
					"Accounts Receivable",
					balance,
					0n,
					"Credit sale (udhaar)" + who,
				);
				post(
					r,
					"Discount Allowed",
					discount,
					0n,
					"Discount on sale" + who,
				);
				post(
					r,
					"Gift Card Liability",
					m(r.gift),
					0n,
					"Gift card redeemed" + who,
				);
				post(
					r,
					"Layaway Deposits",
					m(r.layawayAmount),
					0n,
					"Layaway deposit applied" + who,
				);
				post(
					r,
					r.serviceRef ? "Service Income" : "Sales",
					0n,
					gross,
					(r.serviceRef
						? "Service job " + r.serviceRef
						: r.recurringRef
							? "Recurring invoice " + r.recurringRef
							: "Sale") + who,
				);
				post(r, "Tax Payable", 0n, tax, "Output tax on sale" + who);
			} else {
				post(r, "Sales Returns", gross, 0n, "Sales return" + who);
				post(r, "Tax Payable", tax, 0n, "Output tax reversed" + who);
				post(
					r,
					"Discount Allowed",
					0n,
					discount,
					"Discount reversed" + who,
				);
				post(
					r,
					methodAccount(r.cashMethod, options),
					0n,
					cashPaid,
					"Refund" + who,
				);
				post(
					r,
					methodAccount(r.bankMethod, options),
					0n,
					bank,
					"Refund" + who,
				);
				post(
					r,
					"Accounts Receivable",
					0n,
					balance,
					"Credit cancelled by return" + who,
				);
				post(
					r,
					"Gift Card Liability",
					0n,
					m(r.gift),
					"Gift card restored by return" + who,
				);
				post(
					r,
					"Layaway Deposits",
					0n,
					m(r.layawayAmount),
					"Layaway deposit restored by return" + who,
				);
			}
			let cogs = 0n;
			for (const line of r.lines || [])
				cogs += costOf(costs, line.item, micro(line.received));
			if (sale) {
				post(r, "Cost of Goods Sold", cogs, 0n, "Cost of sale" + who);
				post(r, "Inventory", 0n, cogs, "Stock issued" + who);
			} else {
				post(r, "Inventory", cogs, 0n, "Stock returned" + who);
				post(r, "Cost of Goods Sold", 0n, cogs, "Cost reversed" + who);
			}
		} else if (["Purchases", "PurchaseReturns"].includes(r.kind)) {
			const id = r.kind + "|" + key(r.supplier) + "|" + key(r.reference);
			if (postedPurchases.has(id)) continue;
			postedPurchases.add(id);
			const rows = purchases
				.get(key(r.supplier) + "|" + key(r.reference))
				.filter((x) => x.kind === r.kind);
			const first = rows[0];
			const lineTotal = rows.reduce((sum, x) => sum + m(x.total), 0n);
			const inputTax = rows.reduce((sum, x) => sum + m(x.tax), 0n);
			const total =
				first.invoiceTotal != null ? m(first.invoiceTotal) : lineTotal;
			const paid = m(first.paid);
			const who = " · " + first.supplier;
			if (r.kind === "PurchaseReturns") {
				post(
					first,
					"Accounts Payable",
					total,
					0n,
					"Purchase return" + who,
				);
				post(first, "Inventory", 0n, total, "Purchase return" + who);
				continue;
			}
			post(
				first,
				"Inventory",
				lineTotal - inputTax,
				0n,
				"Purchase" + who,
			);
			post(
				first,
				"Input Tax Receivable",
				inputTax,
				0n,
				"Input tax on purchase" + who,
			);
			// Any rounding gap between line totals and the invoice total
			// stays in Inventory so the voucher always balances.
			if (total !== lineTotal)
				post(
					first,
					"Inventory",
					total - lineTotal,
					0n,
					"Purchase rounding" + who,
				);
			post(first, "Accounts Payable", 0n, total, "Purchase" + who);
			post(first, "Accounts Payable", paid, 0n, "Paid at purchase" + who);
			post(
				first,
				methodAccount(first.method, options),
				0n,
				paid,
				"Paid at purchase" + who,
			);
		} else if (r.kind === "Payments") {
			const amount = m(r.amount);
			const account = methodAccount(r.method, options);
			if (r.partyType === "Supplier") {
				post(
					r,
					"Accounts Payable",
					amount,
					0n,
					"Paid to supplier · " + r.party,
				);
				post(r, account, 0n, amount, "Paid to supplier · " + r.party);
			} else {
				post(
					r,
					account,
					amount,
					0n,
					"Received from customer · " + r.party,
				);
				post(
					r,
					"Accounts Receivable",
					0n,
					amount,
					"Received from customer · " + r.party,
				);
			}
		} else if (r.kind === "Expenses") {
			const amount = m(r.amount);
			post(r, r.account, amount, 0n, r.remarks || "Expense");
			post(
				r,
				methodAccount(r.method, options),
				0n,
				amount,
				r.remarks || "Expense",
			);
		} else if (r.kind === "Opening") {
			const value = costOf(costs, r.item, micro(r.received));
			post(r, "Inventory", value, 0n, "Opening stock · " + r.item);
			post(
				r,
				"Opening Balance Equity",
				0n,
				value,
				"Opening stock · " + r.item,
			);
		} else if (r.kind === "Adjustments") {
			const value = costOf(costs, r.item, micro(r.received));
			const note = "Stock adjustment " + r.direction + " · " + r.item;
			if (r.direction === "Out") {
				post(r, "Stock Adjustment", value, 0n, note);
				post(r, "Inventory", 0n, value, note);
			} else {
				post(r, "Inventory", value, 0n, note);
				post(r, "Stock Adjustment", 0n, value, note);
			}
		} else if (r.kind === "Production") {
			// Components become finished goods at rolled-up component
			// cost: value moves inside Inventory, net zero, but the run
			// stays visible in the day book and finished stock carries
			// its cost into valuation/COGS through the cost pools.
			const value = m(r.cost);
			post(
				r,
				"Inventory",
				value,
				0n,
				"Production finished goods · " + r.item,
			);
			post(
				r,
				"Inventory",
				0n,
				value,
				"Production components consumed · " + (r.bom || r.item),
			);
		} else if (r.kind === "Customers" && m(r.openingBalance)) {
			const amount = m(r.openingBalance);
			post(
				r,
				"Accounts Receivable",
				amount,
				0n,
				"Opening balance · " + r.name,
			);
			post(
				r,
				"Opening Balance Equity",
				0n,
				amount,
				"Opening balance · " + r.name,
			);
		} else if (r.kind === "Suppliers" && m(r.openingBalance)) {
			const amount = m(r.openingBalance);
			post(
				r,
				"Opening Balance Equity",
				amount,
				0n,
				"Opening balance · " + r.name,
			);
			post(
				r,
				"Accounts Payable",
				0n,
				amount,
				"Opening balance · " + r.name,
			);
		} else if (r.kind === "Accounts" && m(r.openingBalance)) {
			const amount = m(r.openingBalance);
			const debitNormal = ["Asset", "Expense"].includes(r.type);
			if (debitNormal) {
				post(r, r.name, amount, 0n, "Opening balance · " + r.name);
				post(
					r,
					"Opening Balance Equity",
					0n,
					amount,
					"Opening balance · " + r.name,
				);
			} else {
				post(
					r,
					"Opening Balance Equity",
					amount,
					0n,
					"Opening balance · " + r.name,
				);
				post(r, r.name, 0n, amount, "Opening balance · " + r.name);
			}
		} else if (r.kind === "GiftCards") {
			const amount = m(r.amount);
			post(
				r,
				methodAccount(r.method, options),
				amount,
				0n,
				"Gift card issued · " + r.code,
			);
			post(
				r,
				"Gift Card Liability",
				0n,
				amount,
				"Gift card issued · " + r.code,
			);
		} else if (r.kind === "Layaway") {
			const deposit = m(r.deposit);
			post(
				r,
				methodAccount(r.method, options),
				deposit,
				0n,
				"Layaway deposit · " + r.reference,
			);
			post(
				r,
				"Layaway Deposits",
				0n,
				deposit,
				"Layaway deposit · " + r.reference,
			);
			if (r.resolution && ["Cancelled", "Completed"].includes(r.status)) {
				const settled =
					r.status === "Cancelled"
						? deposit
						: deposit - (layawaySpent.get(r.reference) || 0n);
				if (settled > 0n) {
					const when = { ...r, date: r.resolutionDate || r.date };
					post(
						when,
						"Layaway Deposits",
						settled,
						0n,
						"Layaway deposit " +
							(r.resolution === "Refund"
								? "refunded"
								: "converted to credit") +
							" · " +
							r.reference,
					);
					post(
						when,
						r.resolution === "Refund"
							? methodAccount(r.resolutionMethod, options)
							: "Accounts Receivable",
						0n,
						settled,
						"Layaway deposit " +
							(r.resolution === "Refund"
								? "refunded"
								: "converted to credit") +
							" · " +
							r.customer,
					);
				}
			}
		} else if (r.kind === "Delivery") {
			const charges = m(r.charges);
			if (charges > 0n) {
				post(
					r,
					methodAccount(r.method, options),
					charges,
					0n,
					"Delivery charges · " + r.saleRef,
				);
				post(
					r,
					"Delivery Income",
					0n,
					charges,
					"Delivery charges · " + r.saleRef,
				);
				if (r.status === "Cancelled") {
					const when = { ...r, date: r.statusDate || r.date };
					post(
						when,
						"Delivery Income",
						charges,
						0n,
						"Delivery cancelled · " + r.saleRef,
					);
					post(
						when,
						methodAccount(r.method, options),
						0n,
						charges,
						"Delivery charges refunded · " + r.saleRef,
					);
				}
			}
		} else if (r.kind === "Payroll") {
			const amount = m(r.net);
			const note = "Salary " + r.month + " · " + r.employee;
			post(r, "Salaries Expense", amount, 0n, note);
			post(
				r,
				r.method === "Payable"
					? "Salaries Payable"
					: methodAccount(r.method, options),
				0n,
				amount,
				note,
			);
		} else if (r.kind === "Assets") {
			const amount = m(r.cost);
			const account = r.account || "Fixed Assets";
			const when = { ...r, date: r.purchaseDate, reference: r.code };
			const note = "Fixed asset · " + r.name;
			post(when, account, amount, 0n, note);
			post(
				when,
				r.method === "Payable"
					? "Accounts Payable"
					: r.method === "Opening"
						? "Opening Balance Equity"
						: methodAccount(r.method, options),
				0n,
				amount,
				note,
			);
		} else if (r.kind === "Depreciation") {
			const amount = m(r.amount);
			const note = "Depreciation " + r.month + " · " + r.asset;
			post(r, "Depreciation Expense", amount, 0n, note);
			post(r, "Accumulated Depreciation", 0n, amount, note);
		} else if (r.kind === "AssetDisposals") {
			const asset = entries.find(
				(e) => e.kind === "Assets" && key(e.code) === key(r.asset),
			);
			const cost = m(asset?.cost);
			const accumulated = entries
				.filter(
					(e) =>
						e.kind === "Depreciation" &&
						key(e.asset) === key(r.asset),
				)
				.reduce((sum, e) => sum + m(e.amount), 0n);
			const proceeds = m(r.proceeds);
			const note = "Asset disposal · " + (asset?.name || r.asset);
			post(r, methodAccount(r.method, options), proceeds, 0n, note);
			post(r, "Accumulated Depreciation", accumulated, 0n, note);
			post(r, asset?.account || "Fixed Assets", 0n, cost, note);
			const gain = proceeds + accumulated - cost;
			if (gain > 0n) post(r, "Gain on Asset Disposal", 0n, gain, note);
			else if (gain < 0n)
				post(r, "Loss on Asset Disposal", -gain, 0n, note);
		} else if (r.kind === "Rentals") {
			const deposit = m(r.deposit);
			const note = "Rental " + r.reference + " · " + r.customer;
			post(
				{ ...r, date: r.startDate || r.date },
				methodAccount(r.depositMethod, options),
				deposit,
				0n,
				"Rental deposit · " + note,
			);
			post(
				{ ...r, date: r.startDate || r.date },
				"Rental Deposits",
				0n,
				deposit,
				"Rental deposit · " + note,
			);
			if (r.status === "Cancelled") {
				post(
					r,
					"Rental Deposits",
					deposit,
					0n,
					"Rental cancelled · " + note,
				);
				post(
					r,
					methodAccount(r.depositMethod, options),
					0n,
					deposit,
					"Rental deposit refunded · " + note,
				);
			} else if (r.status === "Returned") {
				const when = { ...r, date: r.returnDate || r.date };
				const charges = m(r.charges),
					refund = m(r.refund),
					extra = m(r.extraDue);
				post(
					when,
					"Rental Deposits",
					deposit,
					0n,
					"Rental return · " + note,
				);
				post(
					when,
					r.payMethod === "Credit"
						? "Accounts Receivable"
						: methodAccount(r.payMethod, options),
					extra,
					0n,
					"Rental charges extra · " + note,
				);
				post(
					when,
					"Rental Income",
					0n,
					charges,
					"Rental charges · " + note,
				);
				post(
					when,
					methodAccount(r.depositMethod, options),
					0n,
					refund,
					"Rental deposit refunded · " + note,
				);
			}
		} else if (r.kind === "Journals") {
			const amount = m(r.amount);
			const note = r.narration || "Journal voucher";
			post(r, r.debitAccount, amount, 0n, note);
			post(r, r.creditAccount, 0n, amount, note);
		}
	}
	// Day-book order: by date, opening (dateless) first, then posting order.
	lines.sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq);
	return lines;
}

const publicLine = (line, precision) => ({
	date: line.date,
	reference: line.reference,
	kind: line.kind,
	account: line.account,
	debit: money(line.debit, precision),
	credit: money(line.credit, precision),
	narration: line.narration,
	by: line.by,
});

// Day book: every derived posting line, optionally within a date range.
export function journalEntries(
	entries,
	precision,
	options = {},
	from = "",
	to = "",
) {
	return journalLines(entries, precision, options)
		.filter((line) => (!from && !to) || inRange(line.date, from, to))
		.map((line) => publicLine(line, precision));
}

// Debit/credit totals and signed balance (debit positive) per account,
// optionally as of a date (inclusive). Accounts with no postings are
// included with zero balances so the chart is complete.
export function accountBalances(entries, precision, options = {}, asOf = "") {
	const totals = new Map();
	for (const line of journalLines(entries, precision, options)) {
		if (asOf && line.date > asOf) continue;
		const row = totals.get(key(line.account)) || { debit: 0n, credit: 0n };
		row.debit += line.debit;
		row.credit += line.credit;
		totals.set(key(line.account), row);
	}
	return chartOfAccounts(entries).map((account) => {
		const row = totals.get(key(account.name)) || { debit: 0n, credit: 0n };
		return {
			...account,
			debit: money(row.debit, precision),
			credit: money(row.credit, precision),
			balance: money(row.debit - row.credit, precision),
		};
	});
}

export function trialBalance(entries, precision, options = {}, asOf = "") {
	const rows = accountBalances(entries, precision, options, asOf)
		.filter((row) => row.balance !== 0)
		.map((row) => ({
			...row,
			debitBalance: row.balance > 0 ? row.balance : 0,
			creditBalance: row.balance < 0 ? -row.balance : 0,
		}));
	const total = (field) =>
		money(
			rows.reduce((sum, row) => sum + minor(row[field], precision), 0n),
			precision,
		);
	const totalDebit = total("debitBalance");
	const totalCredit = total("creditBalance");
	return {
		rows,
		totalDebit,
		totalCredit,
		balanced: totalDebit === totalCredit,
	};
}

// One account's ledger with a running balance (debit positive). Postings
// before `from` fold into the opening balance.
export function ledger(
	entries,
	precision,
	account,
	options = {},
	from = "",
	to = "",
) {
	let opening = 0n;
	const rows = [];
	for (const line of journalLines(entries, precision, options)) {
		if (key(line.account) !== key(account)) continue;
		const delta = line.debit - line.credit;
		if (from && line.date < from) {
			opening += delta;
			continue;
		}
		if (to && line.date > to) continue;
		rows.push({ line, delta });
	}
	let balance = opening;
	return {
		account,
		opening: money(opening, precision),
		rows: rows.map(({ line, delta }) => {
			balance += delta;
			return {
				...publicLine(line, precision),
				balance: money(balance, precision),
			};
		}),
		closing: money(balance, precision),
	};
}

// Cash & bank book: daily movement and closing balance for one account.
export function cashBook(
	entries,
	precision,
	account,
	options = {},
	from = "",
	to = "",
) {
	const book = ledger(entries, precision, account, options, from, to);
	const days = new Map();
	for (const row of book.rows) {
		const day = days.get(row.date) || {
			date: row.date,
			debit: 0n,
			credit: 0n,
			closing: row.balance,
		};
		day.debit += minor(row.debit, precision);
		day.credit += minor(row.credit, precision);
		day.closing = row.balance;
		days.set(row.date, day);
	}
	return {
		account,
		opening: book.opening,
		rows: Array.from(days.values()).map((day) => ({
			date: day.date,
			debit: money(day.debit, precision),
			credit: money(day.credit, precision),
			closing: day.closing,
		})),
		closing: book.closing,
	};
}

// Profit & loss from the journal. Income is credit-minus-debit and
// expenses debit-minus-credit within the range, so manual journals and
// stock adjustments are included; without them this matches the Phase 1
// report (net sales = Sales - Sales Returns - Discount Allowed).
export function journalProfitAndLoss(
	entries,
	precision,
	options = {},
	from = "",
	to = "",
) {
	const activity = new Map();
	for (const line of journalLines(entries, precision, options)) {
		if ((from || to) && !inRange(line.date, from, to)) continue;
		const row = activity.get(key(line.account)) || 0n;
		activity.set(key(line.account), row + line.debit - line.credit);
	}
	const section = (type, sign) =>
		chartOfAccounts(entries)
			.filter((account) => account.type === type)
			.map((account) => ({
				account: account.name,
				amount: money(
					sign * (activity.get(key(account.name)) || 0n),
					precision,
				),
			}))
			.filter((row) => row.amount !== 0);
	const income = section("Income", -1n);
	const expenses = section("Expense", 1n);
	const sum = (rows) =>
		money(
			rows.reduce(
				(total, row) => total + minor(row.amount, precision),
				0n,
			),
			precision,
		);
	const totalIncome = sum(income);
	const totalExpenses = sum(expenses);
	return {
		income,
		totalIncome,
		expenses,
		totalExpenses,
		netProfit: money(
			minor(totalIncome, precision) - minor(totalExpenses, precision),
			precision,
		),
	};
}

// Balance sheet as of a date. Retained profit (all income less expenses
// to that date) sits in equity, so Assets = Liabilities + Equity holds
// whenever the journal balances, which it does by construction.
export function balanceSheet(entries, precision, options = {}, asOf = "") {
	const balances = accountBalances(entries, precision, options, asOf);
	const section = (type, sign) =>
		balances
			.filter((row) => row.type === type)
			.map((row) => ({
				code: row.code,
				account: row.name,
				group: row.group,
				amount: money(sign * minor(row.balance, precision), precision),
			}))
			.filter((row) => row.amount !== 0);
	const sum = (rows) =>
		money(
			rows.reduce(
				(total, row) => total + minor(row.amount, precision),
				0n,
			),
			precision,
		);
	const assets = section("Asset", 1n);
	const liabilities = section("Liability", -1n);
	const equity = section("Equity", -1n);
	const retainedProfit = journalProfitAndLoss(
		entries,
		precision,
		options,
		"",
		asOf,
	).netProfit;
	const totalAssets = sum(assets);
	const totalLiabilities = sum(liabilities);
	const totalEquity = money(
		minor(sum(equity), precision) + minor(retainedProfit, precision),
		precision,
	);
	const totalLiabilitiesEquity = money(
		minor(totalLiabilities, precision) + minor(totalEquity, precision),
		precision,
	);
	return {
		assets,
		totalAssets,
		liabilities,
		totalLiabilities,
		equity,
		retainedProfit,
		totalEquity,
		totalLiabilitiesEquity,
		balanced: totalAssets === totalLiabilitiesEquity,
	};
}

// Audit log lite: who recorded what, latest first, derived from the
// entries themselves (by/created/kind/reference). No extra storage.
export function auditTrail(entries, users = [], limit = 200) {
	const names = new Map(users.map((u) => [u.id, u.name]));
	const describe = (r) => {
		switch (r.kind) {
			case "Sale":
				return `Sale ${r.reference} · ${r.customer || ""} · total ${r.total}`;
			case "Return":
				return `Return ${r.reference} for ${r.original} · total ${r.total}`;
			case "Purchases":
				return `Purchase ${r.reference} · ${r.supplier} · ${r.item}`;
			case "PurchaseReturns":
				return `Purchase return ${r.reference} · ${r.supplier} · ${r.item}`;
			case "Quotes":
				return `Quote ${r.reference} · ${r.status} · total ${r.total}`;
			case "Orders":
				return `Purchase order ${r.reference} · ${r.supplier} · ${r.status}`;
			case "Cheques":
				return `Cheque ${r.chequeNumber} · ${r.party} · ${r.amount} · ${r.status}`;
			case "Payments":
				return `${r.partyType === "Supplier" ? "Paid" : "Received"} ${r.amount} · ${r.party} (${r.method})`;
			case "Expenses":
				return `Expense ${r.account} · ${r.amount} (${r.method})`;
			case "GiftCards":
				return `Gift card ${r.code} issued · ${r.amount} (${r.method})`;
			case "Installments":
				return `Installment plan ${r.reference} · ${r.customer} · total ${r.total} for ${r.saleRef}`;
			case "Layaway":
				return `Layaway ${r.reference} · ${r.customer} · deposit ${r.deposit} · ${r.status}`;
			case "Delivery":
				return `Delivery ${r.reference} for ${r.saleRef} · ${r.customer} · ${r.status}`;
			case "DigitalInvoices":
				return `${r.mode} digital invoice ${r.reference} · ${r.status}${r.authorityNumber ? " · " + r.authorityNumber : ""}`;
			case "Employees":
				return `Employee ${r.code} ${r.name} · ${r.designation || ""} · salary ${r.salary}`;
			case "Attendance":
				return `Attendance ${r.employee} · ${r.date} · ${r.status}`;
			case "Payroll":
				return `Payroll ${r.month} · ${r.employee} · net ${r.net} (${r.method})`;
			case "Assets":
				return `Fixed asset ${r.code} ${r.name} · cost ${r.cost}`;
			case "Depreciation":
				return `Depreciation ${r.month} · ${r.asset} · ${r.amount}`;
			case "AssetDisposals":
				return `Asset disposal ${r.asset} · proceeds ${r.proceeds}`;
			case "Budgets":
				return `Budget ${r.month} · ${r.account} · ${r.amount}`;
			case "Journals":
				return `Journal ${r.debitAccount} Dr / ${r.creditAccount} Cr · ${r.amount}`;
			case "Accounts":
				return `Account ${r.code} ${r.name} (${r.type})`;
			case "Open":
				return `Shift opened · float ${r.opening}`;
			case "Close":
				return `Shift closed · counted ${r.counted}, difference ${r.difference}`;
			default:
				return `${r.kind} ${r.code || r.reference || r.item || ""}`.trim();
		}
	};
	return entries
		.map((r, index) => ({
			index,
			created: Number.isFinite(r.created) ? r.created : null,
			date: r.date || createdDate(r),
			by: r.by || "",
			byName: names.get(r.by) || r.cashier || r.operator || r.by || "—",
			kind: r.kind,
			reference: r.reference || r.code || "",
			summary: describe(r),
		}))
		.sort(
			(a, b) => (b.created ?? 0) - (a.created ?? 0) || b.index - a.index,
		)
		.slice(0, Math.max(0, limit))
		.map((row) => {
			const { index: _index, ...rest } = row;
			return rest;
		});
}
