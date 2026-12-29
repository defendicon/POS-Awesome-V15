import { inventory } from "./records.mjs";
import { encodeCode39 } from "./code39.mjs";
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
				category: item.category || "",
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
// extras: { promotion, loyaltyBalance } resolved by bill() from the
// book; the UI passes the same shape so preview and posting agree.
// A promotion replaces the manual discount (never stacks); loyalty
// redemption is an extra discount before tax, capped at the amount
// left after discount, and posts through Discount Allowed.
export function quote(catalog, cfg, input, extras = {}) {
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
	let discount = input.percent
		? ratio(gross, fixed(input.discount, 2), 10000)
		: fixed(input.discount, p);
	let promotionName = "";
	if (extras.promotion) {
		const promo = extras.promotion;
		check(
			gross >= fixed(promo.minSubtotal || "0", p),
			"Promotion needs a higher subtotal.",
		);
		discount =
			promo.type === "percent"
				? ratio(gross, fixed(promo.value, 2), 10000)
				: Math.min(gross, fixed(promo.value, p));
		promotionName = promo.name;
	}
	const taxRate = fixed(input.tax, 2);
	check(
		discount <= gross &&
			taxRate <= 10000 &&
			(!input.percent || Number(input.discount) <= 100),
		"Check discount and tax.",
	);
	let loyaltyRedeemed = 0,
		loyaltyAmount = 0;
	if (cfg.loyaltyEnabled && Number(input.loyaltyRedeem) > 0) {
		check(catalog.customerCode, "Select a customer for loyalty points.");
		loyaltyRedeemed = Math.floor(Number(input.loyaltyRedeem));
		check(
			Number.isSafeInteger(loyaltyRedeemed) &&
				loyaltyRedeemed <= (extras.loyaltyBalance || 0),
			"Not enough loyalty points.",
		);
		loyaltyAmount = Math.min(
			gross - discount,
			Math.round(
				loyaltyRedeemed * Number(cfg.loyaltyPointValue || 0) * scale,
			),
		);
		check(loyaltyAmount > 0, "Loyalty points have no value.");
		discount += loyaltyAmount;
	}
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
		promotion: promotionName,
		loyaltyRedeemed,
		loyaltyAmount: loyaltyAmount / scale,
		loyaltyEarned:
			cfg.loyaltyEnabled && catalog.customerCode
				? Math.floor(
						(total / scale / 100) *
							Number(cfg.loyaltyPointsPer100 || 0),
					)
				: 0,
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
	check(
		user.role === "admin" || cfg.cashierCanRefund === true,
		"Administrator access required.",
	);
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
	const balance =
		share(
			minor(original.balance || 0),
			sum("total") + total,
			minor(original.total),
		) - sum("balance");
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
		balance: balance / scale,
		change: 0,
		// Loyalty reverses with the refund share: earned points are
		// clawed back and redeemed points are given back.
		loyaltyEarned:
			-share(
				Number(original.loyaltyEarned || 0),
				cumulative,
				minor(original.gross),
			) + previous.reduce((n, r) => n - Number(r.loyaltyEarned || 0), 0),
		loyaltyRedeemed:
			-share(
				Number(original.loyaltyRedeemed || 0),
				cumulative,
				minor(original.gross),
			) +
			previous.reduce((n, r) => n - Number(r.loyaltyRedeemed || 0), 0),
		loyaltyAmount:
			(share(
				minor(original.loyaltyAmount || 0),
				cumulative,
				minor(original.gross),
			) -
				sum("loyaltyAmount")) /
			scale,
	};
}
// Outstanding khata balance per customer code: opening balance plus
// credit-sale balances, minus return-cancelled credit and Payments.
export function customerBalances(entries, precision) {
	const scale = 10 ** precision;
	const units = (n) => Math.round(Number(n || 0) * scale);
	const balances = {};
	const add = (code, amount) => {
		if (code) balances[code] = (balances[code] || 0) + amount;
	};
	for (const r of entries) {
		if (r.kind === "Customers") add(r.code, units(r.openingBalance));
		else if (r.kind === "Sale") add(r.customerCode, units(r.balance));
		else if (r.kind === "Return") add(r.customerCode, -units(r.balance));
		else if (r.kind === "Payments" && r.partyType === "Customer")
			add(r.party, -units(r.amount));
	}
	for (const code of Object.keys(balances)) balances[code] /= scale;
	return balances;
}
// Loyalty points per customer code, derived from sales and returns
// (return entries carry negative earned/redeemed shares).
export function loyaltyBalances(entries) {
	const balances = {};
	for (const r of entries) {
		if (!["Sale", "Return"].includes(r.kind) || !r.customerCode) continue;
		balances[r.customerCode] =
			(balances[r.customerCode] || 0) +
			Number(r.loyaltyEarned || 0) -
			Number(r.loyaltyRedeemed || 0);
	}
	return balances;
}
export function bill(book, data, state, user, now) {
	const cfg = state.settings;
	if (!data.sale && !data.refund && !data.quote && !data.quoteStatus)
		return {
			entries: book.entries.filter((r) =>
				[
					"Items",
					"Units",
					"Customers",
					"Prices",
					"Quotes",
					"Promotions",
				].includes(r.kind),
			),
			loyaltyBalances: loyaltyBalances(book.entries),
			balances: inventory(book.entries).Inventory,
			history: book.entries.filter(
				(r) =>
					["Sale", "Return"].includes(r.kind) &&
					(user.role === "admin" || r.by === user.id),
			),
			revision: book.revision,
			shift: !!drawer(book, cfg).active,
			customerBalances: customerBalances(book.entries, cfg.precision),
		};
	check(
		data.revision === book.revision,
		"Register changed. Reload and check receipts before retrying.",
	);
	if (data.quote || data.quoteStatus) {
		const date = new Intl.DateTimeFormat("sv-SE", {
			timeZone: cfg.timezone,
		}).format(new Date(now));
		if (data.quoteStatus) {
			const { reference, status } = data.quoteStatus;
			check(
				["Converted", "Expired", "Cancelled"].includes(status),
				"Choose a quote status.",
			);
			let found = false;
			const entries = book.entries.map((r) => {
				if (r.kind === "Quotes" && r.reference === reference) {
					found = true;
					return { ...r, status };
				}
				return r;
			});
			check(found, "Quote not found.");
			return {
				entries,
				company: state.id,
				revision: book.revision + 1,
				quote: true,
			};
		}
		const input = data.quote;
		checkLines(input.lines);
		const requestedQ = new Set(
			input.lines.map((line) => String(line.item).toLowerCase()),
		);
		const subsetQ = book.entries.filter((row) => {
			if (row.kind === "Customers") return row.code === input.customer;
			if (row.kind === "Items")
				return requestedQ.has(row.code.toLowerCase());
			return (
				(row.kind === "Prices" || row.kind === "Units") &&
				requestedQ.has(row.item.toLowerCase())
			);
		});
		const priced = quote(catalogue(subsetQ, cfg, input.customer, []), cfg, {
			...input,
			cash: "",
			bank: "0",
			loyaltyRedeem: 0,
		});
		const entry = {
			kind: "Quotes",
			reference: "Q-" + (book.revision + 1),
			date,
			customer: priced.customerCode || "",
			total: String(priced.total),
			status: "Open",
			data: JSON.stringify({
				lines: input.lines,
				discount: input.discount,
				percent: !!input.percent,
				tax: input.tax,
				customerName: priced.customer,
			}),
			by: user.id,
			created: now,
		};
		return {
			entries: [...book.entries, entry],
			company: state.id,
			revision: book.revision + 1,
			quote: entry,
		};
	}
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
	if (cfg.requireShift)
		check(drawer(book, cfg).active, "Open a shift before billing.");
	const promotion = input.promotion
		? book.entries.find(
				(r) =>
					r.kind === "Promotions" &&
					r.code === input.promotion &&
					r.active === "Yes",
			)
		: undefined;
	check(!input.promotion || promotion, "Promotion is not active.");
	const result = quote(
		catalogue(subset, cfg, input.customer, []),
		cfg,
		input,
		{
			promotion,
			loyaltyBalance: loyaltyBalances(book.entries)[input.customer] || 0,
		},
	);
	if (user.role !== "admin" && !input.promotion && result.discount > 0) {
		const limit = cfg.maxCashierDiscountPercent ?? 100;
		const manual = result.discount - Number(result.loyaltyAmount || 0);
		const percent = result.gross ? (manual / result.gross) * 100 : 0;
		check(
			percent <= limit + 1e-9 || input.adminApproved === true,
			"Discount above your limit (" + limit + "%). Ask an administrator.",
		);
	}
	const balance = Math.max(
		0,
		-Math.round(result.change * 10 ** cfg.precision),
	);
	if (balance > 0) {
		check(
			input.credit === true && result.customerCode,
			"Payment is short. Select a customer and enable Credit sale for udhaar.",
		);
		const client = book.entries.find(
			(r) => r.kind === "Customers" && r.code === result.customerCode,
		);
		if (client?.creditLimit !== undefined && client.creditLimit !== "") {
			const scale = 10 ** cfg.precision;
			const outstanding = Math.round(
				(customerBalances(book.entries, cfg.precision)[
					result.customerCode
				] || 0) * scale,
			);
			check(
				outstanding + balance <=
					Math.round(Number(client.creditLimit) * scale),
				"Credit limit exceeded for " + result.customer + ".",
			);
		}
	}
	const receipt = {
		...result,
		kind: "Sale",
		credit: balance > 0,
		balance: balance / 10 ** cfg.precision,
		change: balance > 0 ? 0 : result.change,
		reference: (cfg.invoicePrefix || "S") + "-" + (book.revision + 1),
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
		// Snapshot the store profile so reprints match the original receipt
		// even after settings change.
		profile: {
			phone: cfg.phone || "",
			address: cfg.address || "",
			taxId: cfg.taxId || "",
			receiptHeader: cfg.receiptHeader || "",
			receiptFooter: cfg.receiptFooter || "",
			returnPolicy: cfg.returnPolicy || "",
			taxName: cfg.taxName || "Tax",
			paperWidth: cfg.paperWidth || "80",
			showCustomerOnReceipt: cfg.showCustomerOnReceipt !== false,
			showCashierOnReceipt: cfg.showCashierOnReceipt !== false,
			currencySymbol: cfg.currencySymbol || "",
			receiptDesign: cfg.receiptDesign || "classic",
			receiptFontSize: cfg.receiptFontSize || "normal",
			showInvoiceBarcode: cfg.showInvoiceBarcode === true,
			receiptLogoText: cfg.receiptLogoText || "",
		},
	};
	const entries = [...book.entries, receipt];
	inventory(entries, cfg.allowNegativeStock === true, book.entries.length);
	return { entries, company: state.id, revision: book.revision + 1 };
}
export function receiptText(r, cfg) {
	const profile = { ...(cfg || {}), ...(r.profile || {}) };
	const money = (n) => Number(n).toFixed(r.precision);
	const width = String(profile.paperWidth) === "58" ? 32 : 48;
	const design = ["modern", "compact", "detailed", "minimal"].includes(
		profile.receiptDesign,
	)
		? profile.receiptDesign
		: "classic";
	const rule = (design === "modern" ? "=" : "-").repeat(width);
	const wrap = (text) => {
		const lines = [];
		for (const part of String(text).split("\n")) {
			let rest = part.trim();
			while (rest.length > width) {
				let cut = rest.lastIndexOf(" ", width);
				if (cut < width / 2) cut = width;
				lines.push(rest.slice(0, cut).trim());
				rest = rest.slice(cut).trim();
			}
			if (rest) lines.push(rest);
		}
		return lines;
	};
	const center = (text) => {
		const t = String(text).slice(0, width);
		return " ".repeat(Math.max(0, Math.floor((width - t.length) / 2))) + t;
	};
	const row = (left, right) => {
		const l = String(left).slice(
			0,
			Math.max(1, width - String(right).length - 1),
		);
		return (
			l +
			" ".repeat(Math.max(1, width - l.length - String(right).length)) +
			right
		);
	};
	const taxName = profile.taxName || "Tax";
	const balance = Number(r.balance || 0);
	const logo = profile.receiptLogoText
		? [center(profile.receiptLogoText)]
		: [];
	const header = [
		...logo,
		...(design === "modern" || design === "minimal"
			? [center(String(r.company).toUpperCase())]
			: wrap(r.company)),
		...(profile.receiptHeader ? wrap(profile.receiptHeader) : []),
		...(design === "minimal"
			? []
			: profile.address
				? wrap(profile.address)
				: []),
		design !== "minimal" && profile.phone ? "Phone " + profile.phone : "",
		design !== "minimal" && profile.taxId ? "NTN " + profile.taxId : "",
		design === "minimal" ? "" : r.warehouse,
	];
	const meta = [
		r.kind + " " + r.reference + "  " + r.date,
		r.original ? "Refund for " + r.original + " · " + r.reason : "",
		profile.showCashierOnReceipt === false || design === "minimal"
			? ""
			: "Cashier " + r.cashier,
		profile.showCustomerOnReceipt === false || design === "minimal"
			? ""
			: "Customer " + r.customer,
		design === "minimal"
			? ""
			: r.list + " · " + (profile.currencySymbol || r.currency),
	];
	const itemLines =
		design === "compact" || design === "minimal"
			? r.lines.map((l) =>
					row(
						design === "compact"
							? `${l.quantity} x ${l.name}`
							: l.name,
						money(l.amount),
					),
				)
			: design === "modern"
				? r.lines.flatMap((l) => [
						row(l.name, money(l.amount)),
						`  ${l.quantity} ${l.unit} × ${l.rate}`,
					])
				: r.lines.flatMap((l) => [
						...wrap(l.item + " " + l.name),
						l.quantity +
							" " +
							l.unit +
							" × " +
							l.rate +
							" = " +
							money(l.amount),
						...(design === "detailed"
							? [
									`  Code ${l.item} · Unit ${l.unit} · Rate ${l.rate}`,
								]
							: []),
					]);
	const totals = [
		design === "detailed"
			? row(
					"Items",
					String(r.lines.reduce((n, l) => n + Number(l.quantity), 0)),
				)
			: "",
		design === "minimal" ? "" : row("Subtotal", money(r.gross)),
		r.discount ? row("Discount", "-" + money(r.discount)) : "",
		r.promotion ? "Promotion " + r.promotion : "",
		r.loyaltyRedeemed
			? "Loyalty redeemed " + Math.abs(r.loyaltyRedeemed) + " pts"
			: "",
		r.loyaltyEarned ? "Loyalty earned " + r.loyaltyEarned + " pts" : "",
		r.tax || r.taxRate
			? row(taxName + " " + r.taxRate + "%", money(r.tax))
			: "",
		design === "modern" ? rule : "",
		"TOTAL " + money(r.total),
		design === "modern" ? rule : "",
	];
	const payment =
		design === "minimal"
			? []
			: [
					row(
						r.cashMethod,
						money(balance > 0 ? Math.min(r.cash, r.due) : r.cash),
					),
					r.bank ? row(r.bankMethod, money(r.bank)) : "",
					balance > 0 ? row("Paid", money(r.total - balance)) : "",
					balance > 0
						? row("Balance due", money(balance))
						: row("Change", money(r.change)),
				];
	const barcode = profile.showInvoiceBarcode
		? (() => {
				const encoded = encodeCode39(r.reference);
				let line = "";
				if (encoded.width <= width) {
					const scale = Math.max(
						1,
						Math.floor(width / encoded.width),
					);
					let cursor = 0;
					for (const bar of encoded.bars) {
						line += " ".repeat((bar.x - cursor) * scale);
						line += "█".repeat(bar.width * scale);
						cursor = bar.x + bar.width;
					}
				} else {
					// Down-sample the modules into the slip width so the
					// barcode line never overflows the paper/preview.
					for (let col = 0; col < width; col++) {
						const at = ((col + 0.5) / width) * encoded.width;
						line += encoded.bars.some(
							(bar) => at >= bar.x && at < bar.x + bar.width,
						)
							? "█"
							: " ";
					}
					line = line.trimEnd();
				}
				return [line, line, center(r.reference)];
			})()
		: [];
	const lines = [
		...header,
		design === "minimal" ? "" : rule,
		...meta,
		design === "compact" || design === "minimal" ? "" : rule,
		...itemLines,
		design === "compact" || design === "minimal" ? "" : rule,
		...totals,
		...(payment.length ? [rule, ...payment] : []),
		...(profile.returnPolicy && design !== "minimal"
			? [rule, ...wrap(profile.returnPolicy)]
			: []),
		...(profile.receiptFooter
			? [design === "minimal" ? "" : rule, ...wrap(profile.receiptFooter)]
			: []),
		...barcode,
	];
	return lines.filter(Boolean).join("\n");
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
		purchaseReturns = 0n,
		paid = 0n,
		expenses = 0n,
		credit = 0n,
		receipts = 0n,
		supplierPayments = 0n;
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
			credit += sign * units(r.balance || 0);
			// Cash actually moves only for the paid part of a credit sale.
			move(r.cashMethod, sign * (units(r.due) - units(r.balance || 0)));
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
		} else if (r.kind === "PurchaseReturns" && r.invoiceTotal != null) {
			const total = units(r.invoiceTotal);
			purchaseReturns += total;
			rows.push({
				date: r.date,
				reference: r.reference,
				type: "Purchase return",
				party: r.supplier,
				operator: r.by,
				amount: money(total),
			});
		} else if (r.kind === "Payments") {
			const amount = units(r.amount);
			if (r.partyType === "Customer") {
				receipts += amount;
				move(r.method, amount);
			} else {
				supplierPayments += amount;
				move(r.method, -amount);
			}
			rows.push({
				date: r.date,
				reference: r.reference,
				type: r.partyType === "Customer" ? "Receipt" : "Payment",
				party: r.party,
				operator: r.by,
				amount: money(r.partyType === "Customer" ? amount : -amount),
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
			"Purchase returns": money(purchaseReturns),
			"Purchase payments": money(paid),
			"Unpaid at purchase": money(purchases - paid),
			Expenses: money(expenses),
			"Credit sales (udhaar)": money(credit),
			"Customer receipts": money(receipts),
			"Supplier payments": money(supplierPayments),
			"Net payments": money(
				sales -
					returns -
					credit +
					receipts -
					supplierPayments -
					paid -
					expenses,
			),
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
