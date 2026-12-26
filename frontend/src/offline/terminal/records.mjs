export const columns = {
	Items: "code name category unit barcode",
	Customers: "code name phone list",
	Suppliers: "code name phone",
	Units: "item unit factor barcode",
	Prices: "list item unit rate",
	Purchases: "reference date supplier item unit quantity rate paid method",
	Expenses: "reference date account amount method remarks",
};
const key = (...parts) => JSON.stringify(parts.map((x) => x.toLowerCase()));
export function applyRows(book, data, state, admin, now) {
	const { kind, rows } = data;
	const fail = (msg) => {
		throw Error("Standalone: " + msg);
	};
	if (!Object.hasOwn(columns, kind) || !Array.isArray(rows) || !rows.length || rows.length > 10000)
		fail("Choose 1–10000 rows.");
	const entries = book.entries.slice(),
		index = new Map(),
		units = new Map(),
		bars = new Set();
	const cfg = state.settings,
		scale = 10 ** cfg.precision;
	function id(k, r) {
		if (k === "Prices") return key(k, r.list, r.item, r.unit);
		if (k === "Units") return key(k, r.item, r.unit);
		if (k === "Purchases") return key(k, r.supplier, r.reference);
		return key(k, r.code || r.reference);
	}
	function register(e, i) {
		index.set(id(e.kind, e), i);
		if (["Items", "Units"].includes(e.kind)) {
			units.set(key(e.item || e.code, e.unit), Number(e.factor || 1));
			if (e.barcode) bars.add(key(e.barcode));
		}
	}
	entries.forEach(register);
	const seen = new Set();
	for (const [i, input] of rows.entries()) {
		const check = (ok, msg) => {
			if (!ok) fail("Row " + (i + 1) + " • " + msg);
		};
		const r = { kind, by: admin.id, created: now };
		for (const field of columns[kind].split(" ")) {
			const val = String(input?.[field] ?? "").trim();
			check(
				(val || ["phone", "category", "barcode", "remarks", "list"].includes(field)) &&
					val.length <= 120 &&
					!/\p{Cc}/u.test(val),
				"Check " + field,
			);
			r[field] = val;
		}
		if (kind === "Prices" || kind === "Customers") r.list ||= cfg.priceList;
		const token = id(kind, r),
			existing = index.get(token);
		check(!seen.has(token), "Duplicate row");
		seen.add(token);
		const old = entries[existing];
		check(
			!old || (data.update === true && !["Purchases", "Expenses"].includes(kind)),
			"Already recorded",
		);
		if (old && kind === "Items") check(old.unit === r.unit, "Base unit cannot change");
		if (r.barcode && (!old?.barcode || key(old.barcode) !== key(r.barcode)))
			check(!bars.has(key(r.barcode)), "Duplicate barcode");
		const decimal = (field, places, positive = false) => {
			const val = r[field];
			check(
				/^\d+(\.\d+)?$/.test(val) &&
					(val.split(".")[1]?.length || 0) <= places &&
					Number(val) <= 1e9 &&
					(!positive || Number(val) > 0),
				"Check " + field,
			);
			return Number(val);
		};
		if (r.item) {
			check(index.has(key("Items", r.item)), "Unknown item");
			const factor = units.get(key(r.item, r.unit));
			if (kind === "Units") {
				check(!factor || old, "Unit already exists");
				decimal("factor", 6, true);
			} else {
				check(factor, "Unknown unit");
				const rate = decimal("rate", cfg.precision);
				if (kind === "Purchases") {
					check(index.has(key("Suppliers", r.supplier)), "Unknown supplier");
					const qty = decimal("quantity", 6, true);
					const product = BigInt(Math.round(qty * 1e6)) * BigInt(Math.round(rate * scale));
					const total = Number((product + 500000n) / 1000000n);
					const paid = Math.round(decimal("paid", cfg.precision) * scale);
					check(Number.isSafeInteger(total) && total >= paid, "Check total and paid amount");
					r.total = total / scale;
					r.outstanding = (total - paid) / scale;
					const stock = (Math.round(qty * 1e6) * Math.round(factor * 1e6)) / 1e6;
					check(Number.isSafeInteger(stock) && stock > 0, "Check base quantity (6 decimals)");
					r.received = stock / 1e6;
				}
			}
		}
		if (kind === "Expenses") decimal("amount", cfg.precision, true);
		if ("method" in r) {
			check([cfg.cash, cfg.bank].includes(r.method), "Unknown payment method");
			check(
				/^\d{4}-\d\d-\d\d$/.test(r.date) &&
					Number.isFinite(Date.parse(r.date)) &&
					new Date(r.date).toISOString().startsWith(r.date),
				"Invalid date",
			);
		}
		const pos = existing ?? entries.length;
		entries[pos] = r;
		register(r, pos);
	}
	return { company: state.id, revision: book.revision + 1, entries };
}
