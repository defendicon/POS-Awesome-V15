import { inventory } from "./records.mjs";
const key = (...parts) => JSON.stringify(parts.map((x) => String(x).toLowerCase()));
function guard(value, msg) {
	if (!value) throw Error("Standalone: " + msg);
}
// Apply an entire pull to a copy. A revision is published only after all pages validate.
export function mergeRemote(book, settings, changes, stock, now = Date.now()) {
	const entries = book.entries.slice();
	const masters = new Map(),
		prices = new Map(),
		units = new Set(),
		balances = new Map();
	const date = new Intl.DateTimeFormat("sv-SE", { timeZone: settings.timezone }).format(new Date(now));
	for (const [i, r] of entries.entries()) {
		if (["Items", "Customers", "Suppliers"].includes(r.kind)) masters.set(key(r.kind, r.code), i);
		if (["Items", "Units"].includes(r.kind)) units.add(key(r.item || r.code, r.unit));
		if (r.kind === "Prices") prices.set(key(r.item, r.unit, r.list), i);
	}
	if (stock) for (const r of inventory(entries).Inventory) balances.set(key(r.item), r.quantity);
	let changed = 0;
	for (const delta of changes) {
		const { kind, code, value } = delta;
		guard(
			["Items", "Customers", "Suppliers", "Prices", "Stock"].includes(kind),
			"Unsupported ERPNext change.",
		);
		const index = masters.get(key(["Prices", "Stock"].includes(kind) ? "Items" : kind, code));
		const local = entries[index];
		guard(local, "Linked record missing locally. Review " + code);
		if (kind === "Stock") {
			guard(stock && Number.isFinite(Number(value)) && value != null, "Invalid stock response.");
			const target = Math.round(Number(value) * 1e6),
				current = Math.round(balances.get(key(code)) * 1e6);
			const diff = target - current;
			guard(
				Number.isSafeInteger(diff) && Math.abs(target / 1e6 - Number(value)) < 1e-9,
				"Stock precision mismatch.",
			);
			if (!diff) continue;
			const qty = Math.abs(diff) / 1e6;
			entries.push({
				kind: "Adjustments",
				origin: "ERPNext",
				by: "ERPNext",
				created: now,
				reference: "ERP-" + (book.revision + 1) + "-" + entries.length,
				date,
				item: local.code,
				unit: local.unit,
				quantity: String(qty),
				received: qty,
				direction: diff > 0 ? "In" : "Out",
				reason: "Warehouse balance · " + delta.stamp,
			});
			balances.set(key(code), target / 1e6);
		} else if (kind === "Prices") {
			const unit = delta.unit || local.unit;
			if (!units.has(key(code, unit))) continue;
			const token = key(code, unit, settings.priceList),
				pos = prices.get(token);
			const price = Number(value),
				rate = price.toFixed(settings.precision);
			guard(
				value != null && price >= 0 && price <= 1e9 && Number(rate) === price,
				"Price precision mismatch for " + code,
			);
			if (pos !== undefined && Number(entries[pos].rate) === price) continue;
			const i = pos ?? entries.length;
			entries[i] = {
				kind: "Prices",
				by: "ERPNext",
				created: now,
				item: local.code,
				unit,
				list: settings.priceList,
				rate,
			};
			prices.set(token, i);
		} else {
			guard(
				typeof value === "string" &&
					value.trim() &&
					value.length <= 120 &&
					!/\p{Cc}/u.test(value),
				"Check ERPNext name for " + code,
			);
			guard(kind !== "Items" || local.unit === delta.unit, "ERPNext base unit changed for " + code);
			const disabled = !!Number(delta.disabled);
			if (local.name === value && !!local.erpDisabled === disabled) continue;
			entries[index] = { ...local, name: value, erpDisabled: disabled };
		}
		changed++;
	}
	if (changed) inventory(entries);
	return { changed, book: changed ? { ...book, entries, revision: book.revision + 1 } : book };
}
