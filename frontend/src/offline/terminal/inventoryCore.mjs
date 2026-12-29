// Inventory core: batch/expiry (FEFO), serial numbers, multi-warehouse
// stock and production cost pools, derived by replaying the local book.
//
// Conventions (same as records.mjs / reports.mjs):
// - Quantities are base units handled in micro units (6 decimals).
// - Money is BigInt minor units at the book precision.
// - Everything is optional: rows without batch/serial/warehouse behave
//   exactly as before, in the default "Main" warehouse, and total stock
//   math is unchanged. Transfers and production only move stock between
//   warehouses / items; they never change the grand total by themselves
//   (production converts components into finished goods).
// - Dates are YYYY-MM-DD strings.

export const DEFAULT_WAREHOUSE = "Main";

const key = (value) => String(value ?? "").toLowerCase();
const micro = (value) => Math.round(Number(value || 0) * 1e6);

// Serials are stored comma-separated on register rows and as an array on
// sale lines; accept either (also space/newline separated from a scanner
// or a pasted list).
export function parseSerials(value) {
	if (Array.isArray(value))
		return value.map((s) => String(s).trim()).filter(Boolean);
	return String(value ?? "")
		.split(/[\s,;]+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

// Warehouse codes known to the book: the implicit default "Main" plus the
// Warehouses register. Register codes keep their recorded casing.
export function warehouseCodes(entries) {
	const codes = [DEFAULT_WAREHOUSE];
	const seen = new Set([key(DEFAULT_WAREHOUSE)]);
	for (const r of entries) {
		if (r.kind !== "Warehouses" || !r.code) continue;
		if (seen.has(key(r.code))) {
			// A register row for Main may carry a friendlier name; the
			// code stays "Main" so old rows keep matching.
			continue;
		}
		seen.add(key(r.code));
		codes.push(r.code);
	}
	return codes;
}
export function branchCodes(entries) {
	const codes = [];
	const seen = new Set();
	for (const r of entries) {
		if (r.kind !== "Branches" || !r.code || seen.has(key(r.code)))
			continue;
		seen.add(key(r.code));
		codes.push(r.code);
	}
	return codes;
}
// Resolve a typed warehouse to its canonical code, or "" when unknown.
export function resolveWarehouse(entries, value) {
	const wanted = key(String(value ?? "").trim() || DEFAULT_WAREHOUSE);
	return warehouseCodes(entries).find((c) => key(c) === wanted) || "";
}
export function resolveBranch(entries, value) {
	const wanted = key(String(value ?? "").trim());
	if (!wanted) return "";
	return branchCodes(entries).find((c) => key(c) === wanted) || "";
}

// Warehouse a movement belongs to. Sale/Return receipts keep the legacy
// `warehouse` display label (the settings warehouse name), so the stock
// warehouse lives in `stockWarehouse`; register rows use `warehouse`.
export function movementWarehouse(row) {
	if (row.kind === "Sale" || row.kind === "Return")
		return row.stockWarehouse || DEFAULT_WAREHOUSE;
	return row.warehouse || DEFAULT_WAREHOUSE;
}

function productionComponents(row) {
	try {
		const parsed = JSON.parse(row.data || "{}");
		return Array.isArray(parsed.components) ? parsed.components : [];
	} catch {
		return [];
	}
}

// Every stock movement in posting order, expanded to one row per item:
// { item, received (base qty, positive), direction In|Out, warehouse,
//   batch, expiry, serials, batches (recorded allocation, sale lines),
//   kind, date, reference, supplier, reason, by, source, index }
export function movementsOf(entries) {
	const movements = [];
	for (const r of entries) {
		if (r.kind === "Sale" || r.kind === "Return") {
			(r.lines || []).forEach((line, index) => {
				movements.push({
					item: line.item,
					received: line.received,
					direction: r.kind === "Sale" ? "Out" : "In",
					warehouse: movementWarehouse(r),
					batch: "",
					expiry: "",
					serials: parseSerials(line.serials),
					batches: Array.isArray(line.batches) ? line.batches : null,
					kind: r.kind,
					date: r.date,
					reference: r.reference,
					reason: r.reason,
					by: r.by,
					source: r,
					index,
				});
			});
		} else if (
			["Opening", "Purchases", "Adjustments", "PurchaseReturns"].includes(
				r.kind,
			)
		) {
			movements.push({
				item: r.item,
				received: r.received,
				direction:
					r.kind === "PurchaseReturns"
						? "Out"
						: r.kind === "Adjustments"
							? r.direction
							: "In",
				warehouse: movementWarehouse(r),
				batch: r.batch || "",
				expiry: r.expiry || "",
				serials: parseSerials(r.serials),
				batches: null,
				kind: r.kind,
				date: r.date,
				reference: r.reference,
				supplier: r.supplier,
				reason: r.reason,
				by: r.by,
				source: r,
			});
		} else if (r.kind === "Transfers") {
			const base = {
				item: r.item,
				received: r.received,
				batch: r.batch || "",
				expiry: r.expiry || "",
				serials: parseSerials(r.serials),
				batches: null,
				kind: r.kind,
				date: r.date,
				reference: r.reference,
				by: r.by,
				source: r,
			};
			movements.push({
				...base,
				direction: "Out",
				warehouse: r.fromWarehouse || DEFAULT_WAREHOUSE,
			});
			movements.push({
				...base,
				direction: "In",
				warehouse: r.toWarehouse || DEFAULT_WAREHOUSE,
				transferIn: true,
			});
		} else if (r.kind === "Production") {
			movements.push({
				item: r.item,
				received: r.received,
				direction: "In",
				warehouse: movementWarehouse(r),
				batch: r.batch || "",
				expiry: r.expiry || "",
				serials: parseSerials(r.serials),
				batches: null,
				kind: r.kind,
				date: r.date,
				reference: r.reference,
				by: r.by,
				source: r,
			});
			for (const component of productionComponents(r))
				movements.push({
					item: component.item,
					received: component.received,
					direction: "Out",
					warehouse: movementWarehouse(r),
					batch: "",
					expiry: "",
					serials: [],
					batches: Array.isArray(component.batches)
						? component.batches
						: null,
					kind: r.kind,
					date: r.date,
					reference: r.reference,
					by: r.by,
					source: r,
					component: true,
				});
		}
	}
	return movements;
}

// --- Batches ------------------------------------------------------------
// A lot is item + warehouse + batch + expiry. Only named batches are
// tracked; unbatched stock is the remainder of the item total and is
// consumed after every batched lot (FEFO: earliest expiry first, lots
// without an expiry last, then oldest posting first).
const lotKey = (item, warehouse, batch, expiry) =>
	JSON.stringify([key(item), key(warehouse), key(batch), expiry || ""]);

function lotMap() {
	const lots = new Map();
	let seq = 0;
	const add = (item, warehouse, batch, expiry, deltaMicro) => {
		if (!batch) return;
		const id = lotKey(item, warehouse, batch, expiry);
		const lot = lots.get(id) || {
			item,
			warehouse,
			batch,
			expiry: expiry || "",
			quantityMicro: 0,
			seq: seq++,
		};
		lot.quantityMicro += deltaMicro;
		lots.set(id, lot);
	};
	// FEFO order over the lots that currently hold stock.
	const fefo = (item, warehouse) =>
		[...lots.values()]
			.filter(
				(lot) =>
					key(lot.item) === key(item) &&
					key(lot.warehouse) === key(warehouse) &&
					lot.quantityMicro > 0,
			)
			.sort(
				(a, b) =>
					(a.expiry || "9999-12-31").localeCompare(
						b.expiry || "9999-12-31",
					) || a.seq - b.seq,
			);
	// Consume qtyMicro FEFO (or from one named lot when batch is given).
	// Returns the allocation [{batch, expiry, quantity}] in base units;
	// any remainder beyond batched stock is reported with batch "".
	const consume = (item, warehouse, qtyMicro, batch, expiry) => {
		const allocation = [];
		let remaining = qtyMicro;
		const candidates = batch
			? [
					lots.get(lotKey(item, warehouse, batch, expiry)) || {
						item,
						warehouse,
						batch,
						expiry: expiry || "",
						quantityMicro: 0,
						seq: seq++,
					},
				]
			: fefo(item, warehouse);
		for (const lot of candidates) {
			if (remaining <= 0) break;
			const take = batch
				? remaining
				: Math.min(remaining, lot.quantityMicro);
			if (take <= 0) continue;
			add(item, warehouse, lot.batch, lot.expiry, -take);
			allocation.push({
				batch: lot.batch,
				expiry: lot.expiry,
				quantity: take / 1e6,
			});
			remaining -= take;
		}
		if (remaining > 0)
			allocation.push({ batch: "", expiry: "", quantity: remaining / 1e6 });
		return allocation;
	};
	return { lots, add, consume };
}

// Replay movements keeping lot balances. Recorded sale allocations are
// honoured exactly; legacy sales without an allocation consume FEFO at
// their posting position, so batch stock stays correct for mixed books.
function replayLots(entries) {
	const { lots, add, consume } = lotMap();
	const transferAllocations = new Map();
	for (const m of movementsOf(entries)) {
		const qty = micro(m.received);
		if (m.kind === "Transfers" && !m.transferIn) {
			// The matching In movement carries the same batch fields; when
			// no batch was named, move FEFO lots so expiry travels along.
			if (m.batch) add(m.item, m.warehouse, m.batch, m.expiry, -qty);
			else
				transferAllocations.set(
					m.source,
					consume(m.item, m.warehouse, qty, "", ""),
				);
		} else if (m.kind === "Transfers" && m.transferIn) {
			if (m.batch) add(m.item, m.warehouse, m.batch, m.expiry, qty);
			else
				for (const part of transferAllocations.get(m.source) || [])
					add(m.item, m.warehouse, part.batch, part.expiry, micro(part.quantity));
		} else if (m.direction === "In") {
			if (m.batches?.length)
				for (const part of m.batches)
					add(m.item, m.warehouse, part.batch, part.expiry, micro(part.quantity));
			else add(m.item, m.warehouse, m.batch, m.expiry, qty);
		} else if (m.batches?.length) {
			for (const part of m.batches)
				if (part.batch)
					add(m.item, m.warehouse, part.batch, part.expiry, -micro(part.quantity));
		} else {
			consume(m.item, m.warehouse, qty, m.batch, m.expiry);
		}
	}
	return lots;
}

function daysUntil(date, today) {
	return Math.round(
		(Date.parse(date + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) /
			86400000,
	);
}

// Current batch stock table: one row per lot holding stock (or negative,
// when negative stock is allowed), with expiry status against `today`.
export function batchStock(entries, today = "") {
	const names = new Map();
	for (const r of entries)
		if (r.kind === "Items")
			names.set(key(r.code), { name: r.name, unit: r.unit });
	const rows = [];
	for (const lot of replayLots(entries).values()) {
		if (!lot.quantityMicro) continue;
		const master = names.get(key(lot.item)) || {};
		const days =
			today && lot.expiry ? daysUntil(lot.expiry, today) : null;
		rows.push({
			item: lot.item,
			name: master.name || lot.item,
			unit: master.unit || "",
			batch: lot.batch,
			expiry: lot.expiry,
			warehouse: lot.warehouse,
			quantity: lot.quantityMicro / 1e6,
			daysToExpiry: days,
			status:
				days == null
					? "No expiry"
					: days < 0
						? "Expired"
						: days <= 30
							? "Expiring soon"
							: "OK",
		});
	}
	return rows.sort(
		(a, b) =>
			(a.expiry || "9999-12-31").localeCompare(b.expiry || "9999-12-31") ||
			String(a.item).localeCompare(String(b.item)) ||
			String(a.batch).localeCompare(String(b.batch)),
	);
}

// Lots expiring within `withinDays` (expired included), soonest first.
export function expiryAlerts(entries, today, withinDays = 30) {
	return batchStock(entries, today).filter(
		(row) =>
			row.quantity > 0 &&
			row.daysToExpiry != null &&
			row.daysToExpiry <= withinDays,
	);
}

// FEFO allocation for a new sale/production consumption, against the
// lots as they stand in `entries`. Pure: does not mutate the book.
// `pending` allocations from earlier lines of the same document are
// subtracted first so two lines cannot promise the same lot twice.
export function allocateFEFO(entries, item, warehouse, quantity, pending = []) {
	const lots = replayLots(entries);
	for (const part of pending)
		if (part.batch) {
			const lot = lots.get(
				lotKey(item, warehouse, part.batch, part.expiry),
			);
			if (lot) lot.quantityMicro -= micro(part.quantity);
		}
	const candidates = [...lots.values()]
		.filter(
			(lot) =>
				key(lot.item) === key(item) &&
				key(lot.warehouse) === key(warehouse) &&
				lot.quantityMicro > 0,
		)
		.sort(
			(a, b) =>
				(a.expiry || "9999-12-31").localeCompare(
					b.expiry || "9999-12-31",
				) || a.seq - b.seq,
		);
	const allocation = [];
	let remaining = micro(quantity);
	for (const lot of candidates) {
		if (remaining <= 0) break;
		const take = Math.min(remaining, lot.quantityMicro);
		allocation.push({
			batch: lot.batch,
			expiry: lot.expiry,
			quantity: take / 1e6,
		});
		remaining -= take;
	}
	if (remaining > 0)
		allocation.push({ batch: "", expiry: "", quantity: remaining / 1e6 });
	return allocation;
}

// --- Serial numbers -----------------------------------------------------
function addMonths(date, months) {
	const [y, m, d] = date.split("-").map(Number);
	const target = new Date(Date.UTC(y, m - 1 + months, 1));
	const lastDay = new Date(
		Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
	).getUTCDate();
	target.setUTCDate(Math.min(d, lastDay));
	return target.toISOString().slice(0, 10);
}

// Serial register derived from the book: every serial ever received,
// with its current status. A serial is unique per item forever; a
// returned serial goes back In stock and may be sold again.
export function serialRegister(entries) {
	const items = new Map();
	for (const r of entries)
		if (r.kind === "Items") items.set(key(r.code), r);
	const register = new Map();
	const row = (serial, item) => {
		const id = key(serial);
		if (!register.has(id))
			register.set(id, {
				serial,
				item,
				name: items.get(key(item))?.name || item,
				status: "In stock",
				warehouse: DEFAULT_WAREHOUSE,
				batch: "",
				expiry: "",
				customer: "",
				saleReference: "",
				saleDate: "",
				warrantyUntil: "",
				receivedDate: "",
				receivedReference: "",
			});
		return register.get(id);
	};
	for (const r of entries) {
		if (
			["Purchases", "Opening", "Production"].includes(r.kind) ||
			(r.kind === "Adjustments" && r.direction === "In")
		) {
			for (const serial of parseSerials(r.serials)) {
				const entry = row(serial, r.item);
				entry.item = r.item;
				entry.name = items.get(key(r.item))?.name || r.item;
				entry.status = "In stock";
				entry.warehouse = movementWarehouse(r);
				entry.batch = r.batch || "";
				entry.expiry = r.expiry || "";
				entry.customer = "";
				entry.saleReference = "";
				entry.saleDate = "";
				entry.warrantyUntil = "";
				entry.receivedDate = r.date || "";
				entry.receivedReference = r.reference || "";
			}
		} else if (r.kind === "Sale") {
			for (const line of r.lines || [])
				for (const serial of parseSerials(line.serials)) {
					const entry = row(serial, line.item);
					entry.status = "Sold";
					entry.warehouse = movementWarehouse(r);
					entry.customer = r.customer || "";
					entry.saleReference = r.reference;
					entry.saleDate = r.date;
					const months = Number(
						items.get(key(line.item))?.warrantyMonths || 0,
					);
					entry.warrantyUntil =
						months > 0 && r.date ? addMonths(r.date, months) : "";
				}
		} else if (r.kind === "Return") {
			for (const line of r.lines || [])
				for (const serial of parseSerials(line.serials)) {
					const entry = row(serial, line.item);
					entry.status = "In stock";
					entry.warehouse = movementWarehouse(r);
					entry.customer = "";
					entry.saleReference = "";
					entry.saleDate = "";
					entry.warrantyUntil = "";
				}
		} else if (r.kind === "PurchaseReturns") {
			for (const serial of parseSerials(r.serials))
				row(serial, r.item).status = "Returned to supplier";
		} else if (r.kind === "Adjustments" && r.direction === "Out") {
			for (const serial of parseSerials(r.serials))
				row(serial, r.item).status = "Adjusted out";
		} else if (r.kind === "Transfers") {
			for (const serial of parseSerials(r.serials))
				row(serial, r.item).warehouse =
					r.toWarehouse || DEFAULT_WAREHOUSE;
		}
	}
	return [...register.values()].sort(
		(a, b) =>
			String(a.item).localeCompare(String(b.item)) ||
			String(a.serial).localeCompare(String(b.serial)),
	);
}

// --- Warehouse stock ----------------------------------------------------
// Stock by item + warehouse. Rows cover every item in Main (even at
// zero, matching the Inventory view) plus any other warehouse holding
// or owing stock. Summing a item's rows always equals its total stock.
export function warehouseStock(entries) {
	const items = new Map();
	for (const r of entries)
		if (r.kind === "Items") items.set(key(r.code), r);
	const balances = new Map();
	const add = (item, warehouse, deltaMicro) => {
		const id = JSON.stringify([key(item), key(warehouse)]);
		const row = balances.get(id) || { item, warehouse, quantityMicro: 0 };
		row.quantityMicro += deltaMicro;
		balances.set(id, row);
	};
	for (const item of items.values()) add(item.code, DEFAULT_WAREHOUSE, 0);
	for (const m of movementsOf(entries))
		add(
			m.item,
			m.warehouse,
			micro(m.received) * (m.direction === "Out" ? -1 : 1),
		);
	return [...balances.values()]
		.filter(
			(row) =>
				row.quantityMicro !== 0 ||
				key(row.warehouse) === key(DEFAULT_WAREHOUSE),
		)
		.map((row) => ({
			item: row.item,
			name: items.get(key(row.item))?.name || row.item,
			unit: items.get(key(row.item))?.unit || "",
			warehouse: row.warehouse,
			quantity: row.quantityMicro / 1e6,
		}))
		.sort(
			(a, b) =>
				String(a.warehouse).localeCompare(String(b.warehouse)) ||
				String(a.name).localeCompare(String(b.name)),
		);
}

// --- Cost pools ---------------------------------------------------------
function minor(value, precision) {
	const n = Number(value ?? 0);
	return Number.isFinite(n) ? BigInt(Math.round(n * 10 ** precision)) : 0n;
}
function divide(numerator, denominator) {
	const half = denominator / 2n;
	return numerator >= 0n
		? (numerator + half) / denominator
		: -((-numerator + half) / denominator);
}

// Weighted-average cost pools per item, replayed in posting order.
// Purchases add cost (excluding recoverable input tax), purchase
// returns remove it, and a production run moves component cost into
// the finished item at the components' average cost at that moment,
// so finished stock carries a real cost and total inventory value is
// preserved. Items never purchased/produced have no cost basis.
export function averageCosts(entries, precision) {
	const costs = new Map();
	const pool = (item) => {
		const token = key(item);
		if (!costs.has(token)) costs.set(token, { total: 0n, quantity: 0n });
		return costs.get(token);
	};
	for (const r of entries) {
		if (r.kind === "Purchases" || r.kind === "PurchaseReturns") {
			const sign = r.kind === "Purchases" ? 1n : -1n;
			const cost = pool(r.item);
			cost.total +=
				sign * (minor(r.total, precision) - minor(r.tax, precision));
			cost.quantity += sign * BigInt(micro(r.received));
		} else if (r.kind === "Production") {
			let produced = minor(r.cost, precision);
			for (const component of productionComponents(r)) {
				const cost = pool(component.item);
				const componentCost =
					component.cost != null
						? minor(component.cost, precision)
						: costOf(costs, component.item, BigInt(micro(component.received)));
				if (r.cost == null) produced += componentCost;
				cost.total -= componentCost;
				cost.quantity -= BigInt(micro(component.received));
			}
			const finished = pool(r.item);
			finished.total += produced;
			finished.quantity += BigInt(micro(r.received));
		}
	}
	return costs;
}
// Cost in minor units of `quantity` (micro, BigInt) base units.
export function costOf(costs, item, quantity) {
	const cost = costs.get(key(item));
	if (!cost || cost.quantity <= 0n || !quantity) return 0n;
	return divide(quantity * cost.total, cost.quantity);
}
