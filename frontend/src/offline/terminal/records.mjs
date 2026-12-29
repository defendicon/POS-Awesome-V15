export const columns = {
	Items: "code name category unit barcode reorderLevel brand",
	Customers: "code name phone list address creditLimit openingBalance",
	Suppliers: "code name phone openingBalance",
	Units: "item unit factor barcode",
	Prices: "list item unit rate",
	Purchases: "reference date supplier item unit quantity rate paid method",
	Opening: "reference date item unit quantity",
	Adjustments: "reference date item unit direction quantity reason",
	Expenses: "reference date account amount method remarks",
	// Khata: money received from customers / paid to suppliers, append-only.
	Payments: "reference date partyType party amount method remarks",
};
// Fields that may be left blank (also keeps older import files valid).
export const optionalFields = [
	"phone",
	"category",
	"barcode",
	"remarks",
	"list",
	"reorderLevel",
	"brand",
	"address",
	"creditLimit",
	"openingBalance",
];
const key = (...parts) => JSON.stringify(parts.map((x) => x.toLowerCase()));
// Replay immutable movement snapshots, including receipts from 0.36.
export function inventory(entries, allowNegative = true, previousCount = 0) {
	const items = new Map(),
		ledger = [],
		movements = [];
	for (const r of entries) {
		if (r.kind === "Items")
			items.set(key(r.code), {
				item: r.code,
				name: r.name,
				unit: r.unit,
				barcode: r.barcode,
				quantity: 0,
			});
		if (r.kind === "Sale" || r.kind === "Return")
			for (const line of r.lines)
				movements.push({
					...line,
					kind: r.kind,
					date: r.date,
					reference: r.reference,
					by: r.by,
					direction: r.kind === "Sale" ? "Out" : "In",
					reason: r.reason,
					source: r,
				});
		if (["Opening", "Purchases", "Adjustments"].includes(r.kind))
			movements.push(r);
	}
	movements.sort(
		(a, b) =>
			a.date.localeCompare(b.date) ||
			Number(b.kind === "Opening") - Number(a.kind === "Opening"),
	);
	const balances = new Map();
	// A later policy change must still allow restocking after historical shortages.
	const added = new Set(entries.slice(previousCount));
	const affected = new Set();
	for (const r of movements) {
		const token = key(r.item),
			item = items.get(token);
		if (!item) throw Error("Standalone: Unknown stock item.");
		if (r.kind === "Opening" && balances.has(token))
			throw Error(
				"Standalone: Opening must be the first movement for " + r.item,
			);
		const delta =
			Math.round(r.received * 1e6) * (r.direction === "Out" ? -1 : 1);
		const balance = (balances.get(token) ?? 0) + delta;
		if (!Number.isSafeInteger(balance))
			throw Error("Standalone: Stock quantity exceeds precision.");
		if (added.has(r.source || r) && delta < 0) affected.add(token);
		if (balance < 0 && !allowNegative && affected.has(token))
			throw Error(
				"Standalone: Negative stock for " + r.item + " on " + r.date,
			);
		balances.set(token, balance);
		item.quantity = balance / 1e6;
		ledger.push({
			date: r.date,
			item: item.item,
			unit: item.unit,
			type: r.kind,
			reference: r.reference,
			supplier: r.supplier,
			change: delta / 1e6,
			balance: item.quantity,
			reason: r.reason,
			by: r.by,
		});
	}
	return { Inventory: Array.from(items.values()), Ledger: ledger };
}
export function applyRows(book, data, state, admin, now) {
	const { kind, rows } = data;
	const fail = (msg) => {
		throw Error("Standalone: " + msg);
	};
	if (
		!Object.hasOwn(columns, kind) ||
		!Array.isArray(rows) ||
		!rows.length ||
		rows.length > 10000
	)
		fail("Choose 1–10000 rows.");
	const entries = book.entries.slice(),
		index = new Map(),
		units = new Map(),
		bars = new Set();
	const cfg = state.settings,
		scale = 10 ** cfg.precision;
	function id(k, r) {
		if (k === "Opening") return key(k, r.item);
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
	const seen = new Set(),
		invoices = new Map();
	for (const [i, input] of rows.entries()) {
		const check = (ok, msg) => {
			if (!ok) fail("Row " + (i + 1) + " • " + msg);
		};
		const r = { kind, by: admin.id, created: now };
		for (const field of columns[kind].split(" ")) {
			const val = String(input?.[field] ?? "").trim();
			check(
				(val || optionalFields.includes(field)) &&
					val.length <= 120 &&
					!/\p{Cc}/u.test(val),
				"Check " + field,
			);
			r[field] = val;
		}
		if (kind === "Prices" || kind === "Customers") r.list ||= cfg.priceList;
		const token = id(kind, r),
			existing = index.get(token);
		const unique =
			kind === "Purchases" ? key(token, r.item, r.unit) : token;
		check(!seen.has(unique), "Duplicate row");
		seen.add(unique);
		const old = entries[existing];
		if (old?.erpDisabled) r.erpDisabled = true;
		check(
			!old ||
				(data.update === true &&
					![
						"Purchases",
						"Expenses",
						"Opening",
						"Adjustments",
						"Payments",
					].includes(kind)),
			"Already recorded",
		);
		if (old && kind === "Items")
			check(old.unit === r.unit, "Base unit cannot change");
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
				if (kind === "Prices") decimal("rate", cfg.precision);
				else {
					const qty = decimal("quantity", 6, true);
					const micro =
						BigInt(Math.round(qty * 1e6)) *
						BigInt(Math.round(factor * 1e6));
					check(
						micro % 1000000n === 0n &&
							Number.isSafeInteger(Number(micro / 1000000n)),
						"Check base quantity (6 decimals)",
					);
					r.received = Number(micro / 1000000n) / 1e6;
					if (kind === "Adjustments")
						check(
							["In", "Out"].includes(r.direction),
							"Choose In or Out",
						);
					if (kind === "Purchases") {
						check(
							index.has(key("Suppliers", r.supplier)) &&
								!entries[
									index.get(key("Suppliers", r.supplier))
								].erpDisabled,
							"Unknown or disabled supplier",
						);
						const rate = decimal("rate", cfg.precision);
						const product =
							BigInt(Math.round(qty * 1e6)) *
							BigInt(Math.round(rate * scale));
						const total = Number((product + 500000n) / 1000000n);
						const paid = Math.round(
							decimal("paid", cfg.precision) * scale,
						);
						r.total = total / scale;
						const invoice = invoices.get(token);
						if (!invoice)
							invoices.set(token, { first: r, total, paid });
						else {
							check(
								invoice.first.date === r.date &&
									invoice.first.method === r.method &&
									invoice.paid === paid,
								"Repeat the same invoice date, method and paid amount",
							);
							invoice.total += total;
							r.paid = "";
						}
					}
				}
			}
		}
		if (kind === "Expenses") decimal("amount", cfg.precision, true);
		if (kind === "Payments") {
			check(
				["Customer", "Supplier"].includes(r.partyType),
				"Choose Customer or Supplier",
			);
			const master =
				r.partyType === "Customer" ? "Customers" : "Suppliers";
			check(
				index.has(key(master, r.party)) &&
					!entries[index.get(key(master, r.party))].erpDisabled,
				"Unknown " + r.partyType.toLowerCase(),
			);
			decimal("amount", cfg.precision, true);
		}
		if (r.creditLimit) decimal("creditLimit", cfg.precision);
		if (r.openingBalance) decimal("openingBalance", cfg.precision);
		if (r.reorderLevel) decimal("reorderLevel", 6);
		if ("date" in r) {
			if ("method" in r)
				check(
					[cfg.cash, cfg.bank].includes(r.method),
					"Unknown payment method",
				);
			check(
				/^\d{4}-\d\d-\d\d$/.test(r.date) &&
					Number.isFinite(Date.parse(r.date)) &&
					new Date(r.date).toISOString().startsWith(r.date),
				"Invalid date",
			);
		}
		const pos = existing ?? entries.length;
		entries[pos] = r;
		if (kind !== "Purchases") register(r, pos);
	}
	for (const { first, total, paid } of invoices.values()) {
		if (!Number.isSafeInteger(total) || paid > total)
			fail("Check total and paid amount for " + first.reference);
		first.invoiceTotal = total / scale;
		first.outstanding = (total - paid) / scale;
	}
	if (["Opening", "Adjustments", "Purchases"].includes(kind))
		inventory(
			entries,
			cfg.allowNegativeStock === true,
			book.entries.length,
		);
	return { company: state.id, revision: book.revision + 1, entries };
}
