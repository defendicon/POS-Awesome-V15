import { inventory } from "./records.mjs";
const check = (ok, msg) => {
	if (!ok) throw Error("Standalone: " + msg);
};
function fixed(value, digits) {
	const text = String(value ?? "");
	check(
		/^\d+(\.\d+)?$/.test(text) &&
			(text.split(".")[1]?.length || 0) <= digits &&
			Number(text) <= 1e9,
		"Check amount or quantity precision.",
	);
	return Math.round(Number(text) * 10 ** digits);
}
function ratio(a, b, divisor) {
	const n = Number(
		(BigInt(a) * BigInt(b) + BigInt(divisor / 2)) / BigInt(divisor),
	);
	check(Number.isSafeInteger(n), "Amount too large.");
	return n;
}
const key = (...values) =>
	JSON.stringify(values.map((v) => String(v).toLowerCase()));
export function catalogue(
	entries,
	cfg,
	customer,
	stock = inventory(entries).Inventory,
) {
	const client = entries.find(
		(r) => r.kind === "Customers" && !r.erpDisabled && r.code === customer,
	);
	check(!customer || client, "Unknown customer.");
	const list = client?.list || cfg.priceList;
	const items = new Map(),
		rates = new Map(),
		balances = new Map();
	for (const r of stock) balances.set(key(r.item), r.quantity);
	for (const r of entries) {
		if (r.kind === "Items") items.set(key(r.code), r);
		if (r.kind === "Prices" && key(r.list) === key(list))
			rates.set(key(r.item, r.unit), r.rate);
	}
	const options = [];
	for (const u of entries) {
		if (!["Items", "Units"].includes(u.kind)) continue;
		const item = items.get(key(u.item || u.code));
		if (item.erpDisabled) continue;
		const rate = rates.get(key(item.code, u.unit));
		if (rate != null)
			options.push({
				item: item.code,
				name: item.name,
				barcode: u.barcode,
				unit: u.unit,
				base: item.unit,
				factor: u.factor || "1",
				available: balances.get(key(item.code)),
				rate,
			});
	}
	const byUnit = new Map(),
		byBarcode = new Map();
	for (const option of options) {
		byUnit.set(key(option.item, option.unit), option);
		if (option.barcode && !byBarcode.has(option.barcode))
			byBarcode.set(option.barcode, option);
	}
	return {
		options,
		byUnit,
		byBarcode,
		list,
		customer: client?.name || cfg.customer,
		customerCode: client?.code || "",
	};
}
function checkLines(lines) {
	check(
		Array.isArray(lines) &&
			lines.length &&
			lines.length <= 500 &&
			lines.every((line) => typeof line?.item === "string"),
		"Add 1–500 items.",
	);
}
export function quote(catalog, cfg, input) {
	const p = cfg.precision,
		scale = 10 ** p;
	checkLines(input.lines);
	const prices =
		catalog.byUnit ??
		new Map(catalog.options.map((r) => [key(r.item, r.unit), r]));
	let gross = 0;
	const lines = input.lines.map((row) => {
		const option = prices.get(key(row.item, row.unit));
		check(option, "Check item and price list.");
		const qty = fixed(row.quantity, 6);
		const product = BigInt(qty) * BigInt(fixed(option.factor, 6));
		const base = Number(product / 1000000n);
		check(
			qty > 0 && product % 1000000n === 0n && Number.isSafeInteger(base),
			"Check base quantity.",
		);
		const amount = ratio(qty, fixed(option.rate, p), 1000000);
		gross += amount;
		check(Number.isSafeInteger(gross), "Total too large.");
		return {
			item: option.item,
			name: option.name,
			unit: option.unit,
			quantity: qty / 1e6,
			received: base / 1e6,
			rate: option.rate,
			amount: amount / scale,
		};
	});
	const discount = input.percent
		? ratio(gross, fixed(input.discount, 2), 10000)
		: fixed(input.discount, p);
	const taxRate = fixed(input.tax, 2);
	check(
		discount <= gross &&
			taxRate <= 10000 &&
			(!input.percent || Number(input.discount) <= 100),
		"Check discount and tax.",
	);
	const tax = ratio(gross - discount, taxRate, 10000);
	const total = gross - discount + tax;
	check(total <= 1e9 * scale, "Invoice too large.");
	const bank = fixed(input.bank, p);
	check((!bank || cfg.bank) && bank <= total, "Check second payment.");
	const due = total - bank;
	const cash = input.cash === "" ? due : fixed(input.cash, p);
	return {
		lines,
		customer: catalog.customer,
		customerCode: catalog.customerCode,
		list: catalog.list,
		gross: gross / scale,
		discount: discount / scale,
		tax: tax / scale,
		taxRate: taxRate / 100,
		total: total / scale,
		cashMethod: cfg.cash,
		bankMethod: cfg.bank,
		bank: bank / scale,
		cash: cash / scale,
		due: due / scale,
		change: (cash - due) / scale,
	};
}
export function refund(book, input, user, now, cfg) {
	check(user.role === "admin", "Administrator access required.");
	const original = book.entries.find(
		(r) => r.kind === "Sale" && r.reference === input.original,
	);
	check(original, "Select an original sale.");
	const reason = String(input.reason || "").trim();
	check(
		reason && reason.length <= 120 && !/\p{Cc}/u.test(reason),
		"Enter a return reason.",
	);
	check(
		Array.isArray(input.quantities) &&
			input.quantities.length === original.lines.length,
		"Check return lines.",
	);
	const previous = book.entries.filter(
		(r) => r.kind === "Return" && r.original === original.reference,
	);
	const scale = 10 ** original.precision;
	const minor = (n) => Math.round(n * scale);
	const share = (amount, part, whole) =>
		whole
			? Number(
					(BigInt(amount) * BigInt(part) + BigInt(whole) / 2n) /
						BigInt(whole),
				)
			: 0;
	const lines = [];
	let gross = 0;
	for (const [i, l] of original.lines.entries()) {
		const qty = fixed(input.quantities[i] || 0, 6);
		if (!qty) continue;
		const sold = fixed(l.quantity, 6);
		const before = previous
			.flatMap((r) => r.lines)
			.filter((x) => x.index === i)
			.reduce((n, x) => n + fixed(x.quantity, 6), 0);
		check(
			before + qty <= sold,
			"Return exceeds remaining quantity on line " + (i + 1),
		);
		const base = BigInt(Math.round(l.received * 1e6)) * BigInt(qty);
		check(
			base % BigInt(sold) === 0n,
			"Return quantity exceeds base precision.",
		);
		const amount =
			share(minor(l.amount), before + qty, sold) -
			share(minor(l.amount), before, sold);
		gross += amount;
		lines.push({
			...l,
			index: i,
			quantity: qty / 1e6,
			received: Number(base / BigInt(sold)) / 1e6,
			amount: amount / scale,
		});
	}
	check(lines.length, "Enter a return quantity.");
	const sum = (field) => previous.reduce((n, r) => n + minor(r[field]), 0);
	const cumulative = sum("gross") + gross;
	const discount =
		share(minor(original.discount), cumulative, minor(original.gross)) -
		sum("discount");
	const tax =
		share(minor(original.tax), cumulative, minor(original.gross)) -
		sum("tax");
	const total = gross - discount + tax;
	const bank =
		share(
			minor(original.bank),
			sum("total") + total,
			minor(original.total),
		) - sum("bank");
	const date = new Intl.DateTimeFormat("sv-SE", {
		timeZone: cfg.timezone,
	}).format(new Date(now));
	check(date >= original.date, "Check terminal date.");
	return {
		...original,
		lines,
		kind: "Return",
		original: original.reference,
		reference: "R-" + (book.revision + 1),
		reason,
		date,
		created: now,
		cashier: user.name,
		by: user.id,
		gross: gross / scale,
		discount: discount / scale,
		tax: tax / scale,
		total: total / scale,
		cash: (total - bank) / scale,
		due: (total - bank) / scale,
		bank: bank / scale,
		change: 0,
	};
}
export function bill(book, data, state, user, now) {
	const cfg = state.settings;
	if (!data.sale && !data.refund)
		return {
			entries: book.entries.filter((r) =>
				["Items", "Units", "Customers", "Prices"].includes(r.kind),
			),
			balances: inventory(book.entries).Inventory,
			history: book.entries.filter(
				(r) =>
					["Sale", "Return"].includes(r.kind) &&
					(user.role === "admin" || r.by === user.id),
			),
			revision: book.revision,
		};
	check(
		data.revision === book.revision,
		"Register changed. Reload and check receipts before retrying.",
	);
	if (data.refund) {
		const receipt = refund(book, data.refund, user, now, cfg);
		const entries = [...book.entries, receipt];
		inventory(
			entries,
			cfg.allowNegativeStock === true,
			book.entries.length,
		);
		return { entries, company: state.id, revision: book.revision + 1 };
	}
	const input = data.sale;
	// Resolve authoritative prices only for the requested SKUs. Stock is
	// validated against the entire movement history below, including this sale.
	checkLines(input.lines);
	const requested = new Set(
		input.lines.map((line) => String(line.item).toLowerCase()),
	);
	const subset = book.entries.filter((row) => {
		if (row.kind === "Customers") return row.code === input.customer;
		if (row.kind === "Items") return requested.has(row.code.toLowerCase());
		return (
			(row.kind === "Prices" || row.kind === "Units") &&
			requested.has(row.item.toLowerCase())
		);
	});
	const result = quote(
		catalogue(subset, cfg, input.customer, []),
		cfg,
		input,
	);
	check(result.change >= 0, "Payment is short.");
	const receipt = {
		...result,
		kind: "Sale",
		reference: "S-" + (book.revision + 1),
		by: user.id,
		cashier: user.name,
		created: now,
		date: new Intl.DateTimeFormat("sv-SE", {
			timeZone: cfg.timezone,
		}).format(new Date(now)),
		company: cfg.company,
		warehouse: cfg.warehouse,
		currency: cfg.currency,
		precision: cfg.precision,
	};
	const entries = [...book.entries, receipt];
	inventory(entries, cfg.allowNegativeStock === true, book.entries.length);
	return { entries, company: state.id, revision: book.revision + 1 };
}
export function receiptText(r) {
	const money = (n) => Number(n).toFixed(r.precision);
	return [
		r.company,
		r.warehouse,
		r.kind + " " + r.reference + "  " + r.date,
		r.original ? "Refund for " + r.original + " · " + r.reason : "",
		r.cashier + " · " + r.customer,
		r.list + " · " + r.currency,
		...r.lines.map(
			(l) =>
				l.item +
				" " +
				l.name +
				"\n" +
				l.quantity +
				" " +
				l.unit +
				" × " +
				l.rate +
				" = " +
				money(l.amount),
		),
		"Subtotal " + money(r.gross),
		"Discount " + money(r.discount),
		"Tax " + r.taxRate + "% " + money(r.tax),
		"TOTAL " + money(r.total),
		r.cashMethod + " " + money(r.cash),
		r.bank ? r.bankMethod + " " + money(r.bank) : "",
		"Change " + money(r.change),
	]
		.filter(Boolean)
		.join("\n");
}

// Work in minor units and use the payment method stored on each document.
export function summary(entries, precision, from = "", to = "") {
	const scale = 10 ** precision;
	const units = (n) => BigInt(Math.round(Number(n) * scale));
	const money = (n) => {
		check(
			Number.isSafeInteger(Number(n)),
			"Report exceeds safe precision. Narrow the date range.",
		);
		return Number(n) / scale;
	};
	const payments = new Map();
	function move(method, amount) {
		if (amount) payments.set(method, (payments.get(method) || 0n) + amount);
	}
	let sales = 0n,
		returns = 0n,
		tax = 0n,
		discount = 0n,
		purchases = 0n,
		paid = 0n,
		expenses = 0n;
	const rows = [];
	for (const r of entries) {
		if (!r.date || r.date < from || (to && r.date > to)) continue;
		if (r.kind === "Sale" || r.kind === "Return") {
			const sign = r.kind === "Sale" ? 1n : -1n;
			const amount = units(r.total);
			if (sign === 1n) sales += amount;
			else returns += amount;
			tax += sign * units(r.tax);
			discount += sign * units(r.discount);
			move(r.cashMethod, sign * units(r.due));
			move(r.bankMethod, sign * units(r.bank));
			rows.push({
				date: r.date,
				reference: r.reference,
				type: r.kind,
				party: r.customer,
				operator: r.cashier,
				amount: money(amount * sign),
			});
		} else if (r.kind === "Purchases" && r.outstanding != null) {
			const total = units(r.invoiceTotal ?? r.total);
			purchases += total;
			paid += units(r.paid);
			move(r.method, -units(r.paid));
			rows.push({
				date: r.date,
				reference: r.reference,
				type: "Purchase",
				party: r.supplier,
				operator: r.by,
				amount: -money(total),
			});
		} else if (r.kind === "Expenses") {
			expenses += units(r.amount);
			move(r.method, -units(r.amount));
			rows.push({
				date: r.date,
				reference: r.reference,
				type: "Expense",
				party: r.account,
				operator: r.by,
				amount: -money(units(r.amount)),
			});
		}
	}
	return {
		totals: {
			Sales: money(sales),
			Refunds: money(returns),
			"Net sales incl. tax": money(sales - returns),
			"Net discount": money(discount),
			"Net tax": money(tax),
			Purchases: money(purchases),
			"Purchase payments": money(paid),
			"Unpaid at purchase": money(purchases - paid),
			Expenses: money(expenses),
			"Net payments": money(sales - returns - paid - expenses),
		},
		methods: Array.from(payments, ([method, value]) => ({
			method,
			amount: money(value),
		})),
		rows: rows.reverse(),
	};
}

// A drawer belongs to the local register. Posting order determines shift membership.
export function drawer(book, cfg) {
	const events = book.entries.filter((r) =>
		["Open", "Close"].includes(r.kind),
	);
	const last = events.at(-1);
	const view = {
		revision: book.revision,
		history: events.filter((r) => r.kind === "Close").reverse(),
	};
	if (last?.kind !== "Open") return view;
	const report = summary(
		book.entries.slice(book.entries.lastIndexOf(last) + 1),
		cfg.precision,
	);
	const net =
		report.methods.find((m) => m.method === last.method)?.amount || 0;
	const scale = 10 ** cfg.precision;
	const expected = Math.round(last.opening * scale) + Math.round(net * scale);
	check(Number.isSafeInteger(expected), "Drawer total exceeds precision.");
	return { ...view, active: last, expected: expected / scale, net };
}
export function postDrawer(book, data, state, user, now) {
	const cfg = state.settings;
	const view = drawer(book, cfg);
	check(
		data.revision === book.revision,
		"Drawer changed. Refresh before continuing.",
	);
	check(
		data.action === (view.active ? "Close" : "Open"),
		"Check current shift.",
	);
	const scale = 10 ** cfg.precision;
	const amount = fixed(data.amount, cfg.precision);
	const notes = String(data.notes || "").trim();
	check(notes.length <= 200, "Shorten shift notes.");
	const event = {
		kind: data.action,
		reference: "D-" + (book.revision + 1),
		by: user.id,
		operator: user.name,
		created: now,
		date: new Intl.DateTimeFormat("sv-SE", {
			timeZone: cfg.timezone,
		}).format(new Date(now)),
		notes,
	};
	if (view.active) {
		const difference = amount - Math.round(view.expected * scale);
		check(!difference || notes, "Explain the cash difference.");
		Object.assign(event, {
			opening: view.active.opening,
			shift: view.active.reference,
			method: view.active.method,
			net: view.net,
			expected: view.expected,
			counted: amount / scale,
			difference: difference / scale,
		});
	} else Object.assign(event, { method: cfg.cash, opening: amount / scale });
	return {
		company: state.id,
		revision: book.revision + 1,
		entries: [...book.entries, event],
	};
}
