// Phase 4E verticals: service/repair job cards, CRM segments and
// campaigns, rentals, recurring subscriptions, e-commerce file sync
// and party statements. Pure derivations over the append-only entry
// book (like operations.mjs / backoffice.mjs): statuses, balances,
// segments and feeds are computed, never stored, so older backups
// gain these views automatically. Money is BigInt minor units at the
// book precision; record fields stay strings, dates stay YYYY-MM-DD.
//
// Money movement itself is posted by accounting.mjs from the rows:
// - a completed job / generated recurring invoice / imported online
//   order is a normal Sale entry (serviceRef / recurringRef /
//   onlineOrderId tags it), so khata balances, drawer and reports
//   see it with no second ledger;
// - a rental deposit is a liability (Rental Deposits) until return,
//   when charges post to Rental Income and the deposit is refunded
//   or applied. There is no hosted portal and no live store API:
//   statements and catalog/order sync are files the retailer sends.

import {
	addDays,
	addMonths,
	formatMinor,
	isDate,
	minorOf,
	moneyOf,
} from "./operations.mjs";
import { inventory } from "./records.mjs";
import { partyBalances } from "./reports.mjs";

const key = (value) => String(value ?? "").toLowerCase();
export { addDays, addMonths, formatMinor, isDate, minorOf, moneyOf };

export const jobStatuses = [
	"Received",
	"In Progress",
	"Ready",
	"Delivered",
	"Cancelled",
];
export const rentalStatuses = ["Out", "Returned", "Cancelled"];
export const recurringCycles = ["Weekly", "Monthly"];

const daysBetween = (from, to) =>
	Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

// ---- Service / repair jobs -----------------------------------------
// A JobCards row is the repair ticket; completing it (billing op
// jobComplete) appends a Sale for the charges and stamps saleRef +
// Delivered on the card in the same book write. The card locks once
// invoiced, so the ticket can never disagree with the invoice.
export function jobCards(entries, precision) {
	return entries
		.filter((r) => r.kind === "JobCards")
		.map((r) => ({
			...r,
			estimateAmount: moneyOf(minorOf(r.estimate, precision), precision),
			chargesAmount: moneyOf(minorOf(r.charges, precision), precision),
			invoiced: Boolean(r.saleRef),
			open: ["Received", "In Progress", "Ready"].includes(r.status),
		}))
		.reverse();
}
export function openJobs(entries, precision) {
	return jobCards(entries, precision).filter((job) => job.open);
}

// ---- CRM segments, occasions, campaigns ----------------------------
function customerStats(entries, precision) {
	const stats = new Map();
	for (const r of entries)
		if (r.kind === "Customers")
			stats.set(key(r.code), {
				code: r.code,
				name: r.name,
				phone: r.phone || "",
				birthday: r.birthday || "",
				anniversary: r.anniversary || "",
				created: r.created || 0,
				spentMinor: 0n,
				orders: 0,
				lastSale: "",
			});
	for (const r of entries) {
		if (!["Sale", "Return"].includes(r.kind) || !r.customerCode) continue;
		const row = stats.get(key(r.customerCode));
		if (!row) continue;
		const sign = r.kind === "Sale" ? 1n : -1n;
		row.spentMinor += sign * minorOf(r.total, precision);
		if (r.kind === "Sale") {
			row.orders += 1;
			if ((r.date || "") > row.lastSale) row.lastSale = r.date || "";
		}
	}
	return [...stats.values()];
}
// Next occurrence (this year or next) of a YYYY-MM-DD occasion.
export function nextOccasion(date, today) {
	if (!isDate(date) || !isDate(today)) return "";
	const monthDay = date.slice(5);
	let next = today.slice(0, 4) + "-" + monthDay;
	// 29 Feb in a non-leap year celebrates on 28 Feb.
	if (!isDate(next)) next = today.slice(0, 4) + "-02-28";
	if (next < today) {
		next = String(Number(today.slice(0, 4)) + 1) + "-" + monthDay;
		if (!isDate(next))
			next = String(Number(today.slice(0, 4)) + 1) + "-02-28";
	}
	return next;
}
export function upcomingOccasions(entries, today, withinDays = 30) {
	const rows = [];
	for (const c of entries.filter((r) => r.kind === "Customers"))
		for (const [field, label] of [
			["birthday", "Birthday"],
			["anniversary", "Anniversary"],
		]) {
			const next = nextOccasion(c[field], today);
			if (next && daysBetween(today, next) <= withinDays)
				rows.push({
					code: c.code,
					name: c.name,
					phone: c.phone || "",
					occasion: label,
					date: c[field],
					next,
					inDays: daysBetween(today, next),
				});
		}
	return rows.sort(
		(a, b) => a.next.localeCompare(b.next) || a.name.localeCompare(b.name),
	);
}
// Segments are derived from sales + khata, never stored: a customer
// moves between them as they buy and pay.
export function crmSegments(entries, precision, today) {
	const stats = customerStats(entries, precision);
	const balances = new Map(
		partyBalances(entries, precision, today).customers.map((row) => [
			key(row.code),
			row,
		]),
	);
	const shape = (row) => ({
		code: row.code,
		name: row.name,
		phone: row.phone,
		spent: moneyOf(row.spentMinor, precision),
		orders: row.orders,
		lastSale: row.lastSale,
		balance: balances.get(key(row.code))?.balance || 0,
	});
	const month = today.slice(0, 7);
	return {
		topSpenders: stats
			.filter((row) => row.spentMinor > 0n)
			.sort((a, b) => (b.spentMinor > a.spentMinor ? 1 : -1))
			.slice(0, 20)
			.map(shape),
		// Bought before, but not in the last 30 days.
		inactive: stats
			.filter(
				(row) => row.lastSale && daysBetween(row.lastSale, today) >= 30,
			)
			.sort((a, b) => a.lastSale.localeCompare(b.lastSale))
			.map(shape),
		outstanding: stats
			.filter((row) => (balances.get(key(row.code))?.balance || 0) > 0)
			.sort(
				(a, b) =>
					(balances.get(key(b.code))?.balance || 0) -
					(balances.get(key(a.code))?.balance || 0),
			)
			.map(shape),
		newThisMonth: stats
			.filter(
				(row) =>
					row.created &&
					new Date(row.created).toISOString().slice(0, 7) === month,
			)
			.map(shape),
		occasions: upcomingOccasions(entries, today),
	};
}
// Saved campaign texts (Campaigns register; message lives in `data`
// so it is not capped by the 120-char register field limit).
export function campaigns(entries) {
	return entries
		.filter((r) => r.kind === "Campaigns")
		.map((r) => ({ ...r, message: r.data || "" }));
}
export function fillTemplate(template, customer, store = "") {
	return String(template ?? "")
		.replaceAll("{name}", customer?.name || "")
		.replaceAll("{store}", store || "")
		.replaceAll(
			"{balance}",
			customer?.balance != null ? String(customer.balance) : "",
		);
}
// wa.me needs digits only, international format. A leading 0 (local
// PK style) is kept as-is minus the 0 only when a country code is
// already impossible to guess — so we never invent one: numbers
// starting with 0 stay local and WhatsApp may not resolve them;
// the UI hints to store numbers with country code (e.g. 92300…).
export function waLink(phone, message) {
	const digits = String(phone ?? "").replace(/\D/g, "");
	if (!digits) return "";
	return (
		"https://wa.me/" +
		digits +
		(message ? "?text=" + encodeURIComponent(message) : "")
	);
}

// ---- Rentals --------------------------------------------------------
// RentalItems is the hire catalogue (quantity = units owned);
// Rentals is one contract. Deposit received is a liability; the
// return settles charges (rent + late fee + extras, entered as one
// charges amount pre-filled by rentalQuote) against the deposit.
export function rentalItems(entries, precision) {
	const out = new Map();
	for (const r of entries)
		if (r.kind === "Rentals" && r.status === "Out")
			out.set(
				key(r.rentalItem),
				(out.get(key(r.rentalItem)) || 0) + Number(r.quantity || 1),
			);
	return entries
		.filter((r) => r.kind === "RentalItems")
		.map((r) => {
			const owned = Number(r.quantity || 1);
			const outCount = out.get(key(r.code)) || 0;
			return {
				...r,
				owned,
				out: outCount,
				available: Math.max(0, owned - outCount),
				dailyRateAmount: moneyOf(
					minorOf(r.dailyRate, precision),
					precision,
				),
				depositAmount: moneyOf(
					minorOf(r.deposit, precision),
					precision,
				),
			};
		});
}
// Rent for start..due inclusive of the start day, plus late days
// past due at the same daily rate. Exact in minor units.
export function rentalQuote(
	item,
	quantity,
	startDate,
	dueDate,
	returnDate,
	precision,
) {
	const rate = minorOf(item?.dailyRate, precision) * BigInt(quantity || 1);
	const rentDays = Math.max(1, daysBetween(startDate, dueDate));
	const lateDays = returnDate
		? Math.max(0, daysBetween(dueDate, returnDate))
		: 0;
	const rentMinor = rate * BigInt(rentDays);
	const lateMinor = rate * BigInt(lateDays);
	return {
		rentDays,
		lateDays,
		rent: moneyOf(rentMinor, precision),
		lateFee: moneyOf(lateMinor, precision),
		total: moneyOf(rentMinor + lateMinor, precision),
		totalMinor: rentMinor + lateMinor,
	};
}
export function rentals(entries, precision, today = "") {
	const items = new Map(
		entries
			.filter((r) => r.kind === "RentalItems")
			.map((r) => [key(r.code), r]),
	);
	return entries
		.filter((r) => r.kind === "Rentals")
		.map((r) => {
			const item = items.get(key(r.rentalItem));
			const quote = rentalQuote(
				item,
				Number(r.quantity || 1),
				r.startDate,
				r.dueDate,
				r.status === "Returned" ? r.returnDate : today,
				precision,
			);
			return {
				...r,
				itemName: item?.name || r.rentalItem,
				derivedStatus:
					r.status === "Out" && today && r.dueDate < today
						? "Overdue"
						: r.status,
				lateDays: r.status === "Out" ? quote.lateDays : quote.lateDays,
				lateFee: quote.lateFee,
				rentDue: quote.total,
				depositAmount: moneyOf(
					minorOf(r.deposit, precision),
					precision,
				),
			};
		})
		.reverse();
}
export function overdueRentals(entries, precision, today) {
	return rentals(entries, precision, today).filter(
		(row) => row.derivedStatus === "Overdue",
	);
}

// ---- Recurring / subscriptions --------------------------------------
// A Recurring template bills one customer every week/month: either
// item lines (JSON in `data`, stock deducted on generation) or a
// description + amount. Generating (billing op recurringGenerate)
// appends a credit Sale for the due period and advances nextDue in
// the same write; the Sale carries recurringRef + period so a period
// can never be billed twice.
export function recurringTemplates(entries, precision, today = "") {
	return entries
		.filter((r) => r.kind === "Recurring")
		.map((r) => {
			let lines = [];
			try {
				lines = JSON.parse(r.data || "[]");
			} catch {
				lines = [];
			}
			if (!Array.isArray(lines)) lines = [];
			return {
				...r,
				lines,
				amountValue: moneyOf(minorOf(r.amount, precision), precision),
				due: r.status === "Active" && today && r.nextDue <= today,
				overdue: r.status === "Active" && today && r.nextDue < today,
			};
		});
}
export function dueRecurring(entries, precision, today) {
	return recurringTemplates(entries, precision, today).filter((r) => r.due);
}
export function advanceDue(nextDue, cycle) {
	return cycle === "Weekly" ? addDays(nextDue, 7) : addMonths(nextDue, 1);
}

// ---- E-commerce file sync -------------------------------------------
// File-based only (no live API keys in the till): export a product
// feed the retailer uploads to WooCommerce/Shopify, import the
// orders CSV the shop exports, export stock levels back. Prices are
// the store price list; stock is the derived inventory.
const csvCell = (value) => {
	const text = String(value ?? "");
	return /[",\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
};
export const toCsvText = (rows) =>
	rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";

export function catalogRows(entries, settings) {
	const stock = new Map(
		inventory(entries).Inventory.map((row) => [
			key(row.item),
			row.quantity,
		]),
	);
	const rates = new Map();
	for (const r of entries)
		if (
			r.kind === "Prices" &&
			key(r.list) === key(settings.priceList) &&
			!rates.has(key(r.item))
		)
			rates.set(key(r.item), r.rate);
	return entries
		.filter((r) => r.kind === "Items" && !r.erpDisabled)
		.map((r) => ({
			sku: r.code,
			name: r.name,
			category: r.category || "",
			brand: r.brand || "",
			barcode: r.barcode || "",
			unit: r.unit,
			price: rates.get(key(r.code)) || "",
			stock: stock.get(key(r.code)) ?? 0,
		}));
}
export function wooCommerceCsv(entries, settings) {
	return toCsvText([
		[
			"Type",
			"SKU",
			"Name",
			"Published",
			"Regular price",
			"Categories",
			"In stock?",
			"Stock",
			"GTIN, UPC, EAN, or ISBN",
		],
		...catalogRows(entries, settings).map((row) => [
			"simple",
			row.sku,
			row.name,
			"1",
			row.price,
			row.category,
			row.stock > 0 ? "1" : "0",
			row.stock,
			row.barcode,
		]),
	]);
}
const slug = (text) =>
	String(text ?? "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "") || "item";
export function shopifyCsv(entries, settings) {
	return toCsvText([
		[
			"Handle",
			"Title",
			"Vendor",
			"Type",
			"Published",
			"Variant SKU",
			"Variant Inventory Qty",
			"Variant Price",
			"Variant Barcode",
			"Status",
		],
		...catalogRows(entries, settings).map((row) => [
			slug(row.name) + "-" + slug(row.sku),
			row.name,
			row.brand || settings.company || "",
			row.category,
			"TRUE",
			row.sku,
			row.stock,
			row.price,
			row.barcode,
			"active",
		]),
	]);
}
export function catalogJson(entries, settings) {
	return (
		JSON.stringify(
			{
				store: settings.company || "",
				currency: settings.currency || "",
				priceList: settings.priceList || "",
				products: catalogRows(entries, settings),
			},
			null,
			2,
		) + "\n"
	);
}
export function stockSyncCsv(entries, settings) {
	return toCsvText([
		["sku", "name", "price", "stock"],
		...catalogRows(entries, settings).map((row) => [
			row.sku,
			row.name,
			row.price,
			row.stock,
		]),
	]);
}
// Minimal RFC-4180 CSV reader (quoted cells, embedded commas/newlines).
export function parseCsv(text) {
	const rows = [];
	let row = [],
		cell = "",
		quoted = false;
	const src = String(text ?? "").replace(/^\uFEFF/, "");
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (quoted) {
			if (ch === '"' && src[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (ch === '"') quoted = false;
			else cell += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === ",") {
			row.push(cell);
			cell = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && src[i + 1] === "\n") i++;
			row.push(cell);
			cell = "";
			if (row.some((value) => value.trim() !== "")) rows.push(row);
			row = [];
		} else cell += ch;
	}
	row.push(cell);
	if (row.some((value) => value.trim() !== "")) rows.push(row);
	return rows;
}
// Online orders CSV: order_id,customer,phone,sku,quantity,price
// (one row per line; order/customer/phone repeat). Header names are
// matched loosely (order id / order_id / order). Returns orders
// grouped by id; throws with a row number on a malformed file so a
// bad import never half-posts.
export function parseOnlineOrders(text) {
	const rows = parseCsv(text);
	if (rows.length < 2)
		throw Error("Standalone: The orders file has no rows.");
	const head = rows[0].map((h) =>
		h
			.trim()
			.toLowerCase()
			.replace(/[\s-]+/g, "_"),
	);
	const col = (...names) => head.findIndex((h) => names.includes(h));
	const at = {
		order: col("order_id", "order", "id", "order_number"),
		customer: col("customer", "customer_name", "name", "buyer"),
		phone: col("phone", "customer_phone", "mobile"),
		sku: col("sku", "item", "item_code", "code"),
		quantity: col("quantity", "qty"),
		price: col("price", "rate", "unit_price"),
	};
	if (at.order < 0 || at.sku < 0 || at.quantity < 0 || at.price < 0)
		throw Error(
			"Standalone: Use headers order_id,customer,phone,sku,quantity,price.",
		);
	const orders = new Map();
	rows.slice(1).forEach((row, index) => {
		const cell = (i) => (i >= 0 ? String(row[i] ?? "").trim() : "");
		const id = cell(at.order),
			sku = cell(at.sku),
			quantity = cell(at.quantity),
			price = cell(at.price);
		if (
			!id ||
			!sku ||
			!/^\d+(\.\d+)?$/.test(quantity) ||
			Number(quantity) <= 0 ||
			!/^\d+(\.\d+)?$/.test(price)
		)
			throw Error(
				"Standalone: Check online order row " + (index + 2) + ".",
			);
		if (!orders.has(id))
			orders.set(id, {
				id,
				customer: cell(at.customer),
				phone: cell(at.phone),
				lines: [],
			});
		orders.get(id).lines.push({ sku, quantity, price });
	});
	return [...orders.values()];
}

// ---- Party statements (portal substitute) ---------------------------
// No hosted portal: the statement is derived on-device and shared as
// print/PDF, a WhatsApp text, or a standalone HTML file.
export function partyStatement(
	entries,
	precision,
	partyType,
	code,
	today = "",
) {
	const masterKind = partyType === "Supplier" ? "Suppliers" : "Customers";
	const master = entries.find(
		(r) => r.kind === masterKind && key(r.code) === key(code),
	);
	if (!master) return null;
	const rows = [];
	const push = (date, reference, description, debit, credit) =>
		rows.push({ date: date || "", reference, description, debit, credit });
	if (minorOf(master.openingBalance, precision))
		push(
			"",
			"",
			"Opening balance",
			minorOf(master.openingBalance, precision),
			0n,
		);
	const seenPurchases = new Set();
	for (const r of entries) {
		if (partyType === "Customer") {
			if (
				r.kind === "Sale" &&
				key(r.customerCode) === key(code) &&
				minorOf(r.balance, precision)
			)
				push(
					r.date,
					r.reference,
					r.serviceRef
						? "Service job " + r.serviceRef
						: r.recurringRef
							? "Recurring invoice " + r.recurringRef
							: "Credit sale (udhaar)",
					minorOf(r.balance, precision),
					0n,
				);
			else if (
				r.kind === "Return" &&
				key(r.customerCode) === key(code) &&
				minorOf(r.balance, precision)
			)
				push(
					r.date,
					r.reference,
					"Return (credit cancelled)",
					0n,
					minorOf(r.balance, precision),
				);
			else if (
				r.kind === "Rentals" &&
				key(r.customer) === key(code) &&
				r.status === "Returned" &&
				r.payMethod === "Credit" &&
				minorOf(r.extraDue, precision)
			)
				push(
					r.returnDate,
					r.reference,
					"Rental charges due",
					minorOf(r.extraDue, precision),
					0n,
				);
		} else {
			if (
				["Purchases", "PurchaseReturns"].includes(r.kind) &&
				key(r.supplier) === key(code) &&
				r.invoiceTotal != null
			) {
				const token = r.kind + "|" + key(r.reference);
				if (seenPurchases.has(token)) continue;
				seenPurchases.add(token);
				if (r.kind === "Purchases") {
					push(
						r.date,
						r.reference,
						"Purchase",
						minorOf(r.invoiceTotal, precision),
						0n,
					);
					if (minorOf(r.paid, precision))
						push(
							r.date,
							r.reference,
							"Paid at purchase",
							0n,
							minorOf(r.paid, precision),
						);
				} else
					push(
						r.date,
						r.reference,
						"Purchase return",
						0n,
						minorOf(r.invoiceTotal, precision),
					);
			}
		}
		if (
			r.kind === "Payments" &&
			r.partyType === partyType &&
			key(r.party) === key(code)
		)
			push(
				r.date,
				r.reference,
				(partyType === "Customer"
					? "Payment received"
					: "Payment made") + (r.method ? " · " + r.method : ""),
				0n,
				minorOf(r.amount, precision),
			);
	}
	rows.sort((a, b) => a.date.localeCompare(b.date));
	let running = 0n;
	const lines = rows.map((row) => {
		running += row.debit - row.credit;
		return {
			date: row.date,
			reference: row.reference,
			description: row.description,
			debit: moneyOf(row.debit, precision),
			credit: moneyOf(row.credit, precision),
			balance: moneyOf(running, precision),
		};
	});
	const balances = partyBalances(entries, precision, today);
	const summary = (
		partyType === "Customer" ? balances.customers : balances.suppliers
	).find((row) => key(row.code) === key(code));
	return {
		partyType,
		code: master.code,
		name: master.name,
		phone: master.phone || "",
		opening: moneyOf(minorOf(master.openingBalance, precision), precision),
		lines,
		balance: moneyOf(running, precision),
		ageing: summary?.ageing || {
			current: 0,
			d31_60: 0,
			d61_90: 0,
			over90: 0,
		},
	};
}
const escapeHtml = (value) =>
	String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
export function statementText(statement, settings = {}) {
	const money = (n) => Number(n || 0).toFixed(settings.precision ?? 2);
	const lines = [
		(settings.company || "Statement") + " — account statement",
		statement.name + " (" + statement.code + ")",
		...statement.lines.map(
			(row) =>
				(row.date || "—") +
				" " +
				row.description +
				(row.reference ? " " + row.reference : "") +
				": " +
				(row.debit ? "+" + money(row.debit) : "-" + money(row.credit)) +
				" → balance " +
				money(row.balance),
		),
		"Balance due: " +
			money(statement.balance) +
			(settings.currency ? " " + settings.currency : ""),
	];
	return lines.join("\n");
}
export function statementHtml(statement, settings = {}) {
	const money = (n) => Number(n || 0).toFixed(settings.precision ?? 2);
	const rows = statement.lines
		.map(
			(row) =>
				"<tr><td>" +
				escapeHtml(row.date || "—") +
				"</td><td>" +
				escapeHtml(row.reference) +
				"</td><td>" +
				escapeHtml(row.description) +
				"</td><td class=n>" +
				(row.debit ? money(row.debit) : "") +
				"</td><td class=n>" +
				(row.credit ? money(row.credit) : "") +
				"</td><td class=n>" +
				money(row.balance) +
				"</td></tr>",
		)
		.join("");
	return (
		"<!doctype html><html><head><meta charset=utf-8><title>Statement — " +
		escapeHtml(statement.name) +
		"</title><style>body{font-family:system-ui,sans-serif;margin:24px;color:#111}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left}.n{text-align:right}</style></head><body><h1>" +
		escapeHtml(settings.company || "Statement") +
		"</h1><p>Account statement · " +
		escapeHtml(statement.name) +
		" (" +
		escapeHtml(statement.code) +
		")</p><table><thead><tr><th>Date<th>Reference<th>Description<th class=n>Debit<th class=n>Credit<th class=n>Balance</thead><tbody>" +
		rows +
		"</tbody></table><p><strong>Balance due: " +
		money(statement.balance) +
		(settings.currency ? " " + escapeHtml(settings.currency) : "") +
		"</strong></p></body></html>\n"
	);
}
