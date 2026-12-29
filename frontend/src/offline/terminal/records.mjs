import {
	DEFAULT_WAREHOUSE,
	allocateFEFO,
	averageCosts,
	costOf,
	movementsOf,
	parseSerials,
	resolveBranch,
	resolveWarehouse,
	batchStock,
	serialRegister,
	warehouseStock,
} from "./inventoryCore.mjs";
import { formatMinor, installmentSchedule, minorOf } from "./operations.mjs";
import {
	attendanceStatuses,
	depreciationForMonth,
	isMonth,
	monthOf,
} from "./backoffice.mjs";

export const columns = {
	// `serialTracked`/`warrantyMonths` appended optional: blank keeps
	// pre-serial books and imports unchanged.
	Items: "code name category unit barcode reorderLevel brand serialTracked warrantyMonths hsCode",
	// birthday/anniversary appended optional (CRM occasions).
	Customers:
		"code name phone list address creditLimit openingBalance taxId birthday anniversary",
	Suppliers: "code name phone openingBalance",
	Units: "item unit factor barcode",
	Prices: "list item unit rate",
	// `tax` (appended last, optional) is the input tax included in the
	// line total; blank keeps pre-tax books and imports unchanged.
	// Batch/expiry/serials/warehouse/branch appended optional on stock
	// rows: blank means unbatched, untracked, Main warehouse, no branch,
	// exactly as before. Serials are comma-separated.
	Purchases:
		"reference date supplier item unit quantity rate paid method tax batch expiry serials warehouse branch",
	Opening: "reference date item unit quantity batch expiry serials warehouse",
	Adjustments:
		"reference date item unit direction quantity reason warehouse batch expiry serials",
	Expenses: "reference date account amount method remarks",
	// Khata: money received from customers / paid to suppliers, append-only.
	Payments: "reference date partyType party amount method remarks plan",
	// Chart-of-accounts additions; seeded accounts live in seededAccounts.
	Accounts: "code name type group openingBalance",
	// Manual journal voucher, append-only. Contra/receipt/payment vouchers
	// are covered by Payments and Journals; do not add duplicates.
	Journals: "reference date debitAccount creditAccount amount narration",
	// Phase 3 registers. Quotes/Orders/Cheques are status-editable only
	// (other fields lock after creation); PurchaseReturns is append-only
	// like Purchases; Promotions is a normal editable master.
	Quotes: "reference date customer total status data",
	Orders: "reference date supplier item unit quantity rate status",
	PurchaseReturns:
		"reference date supplier item unit quantity rate reason warehouse batch serials",
	Cheques:
		"reference date partyType party bank chequeNumber amount dueDate status remarks",
	Promotions: "code name type value minSubtotal active",
	// Phase 4 bank reconciliation: imported statement lines. `amount` is
	// signed from the bank's view (positive = money in / credit on the
	// statement, negative = money out). Only status/matchedRef may change
	// after import, like Cheques, so a statement cannot be rewritten.
	BankStatement:
		"reference date account description amount bankReference status matchedRef",
	// Phase 4 inventory core. Warehouses/Branches are editable masters
	// (Main warehouse exists even with no register row); Transfers and
	// Production are append-only stock vouchers; BOMs is an editable
	// recipe master whose `data` holds the component lines as JSON.
	Warehouses: "code name",
	Branches: "code name",
	Transfers:
		"reference date item unit quantity fromWarehouse toWarehouse batch expiry serials",
	BOMs: "code name item unit quantity data",
	Production:
		"reference date bom item unit quantity warehouse batch expiry serials",
	// Phase 4C operations. GiftCards issues stored value (balance is
	// derived in operations.mjs; only status may change after issue).
	// Installments is a qist plan over one credit sale (`data` holds
	// the generated schedule JSON; only status may change). Layaway
	// holds cart lines in `data` against a deposit (only status and
	// the cancel resolution may change). Delivery is a home-delivery
	// order linked to a sale (status/rider/remarks may change).
	// DigitalInvoices is the FBR/PRA submission queue, one row per
	// sale reference, payload JSON in `data` (only the submission
	// outcome fields may change). None are sent to ERPNext.
	GiftCards: "code date amount method customer expiry status",
	Installments:
		"reference date customer saleRef total count frequency firstDue status data",
	Layaway:
		"reference date customer deposit method total status data resolution resolutionDate resolutionMethod",
	Delivery:
		"reference date saleRef customer address rider charges method status remarks statusDate",
	DigitalInvoices:
		"reference date mode status attempts authorityNumber message data",
	// Phase 4D back office. Employees is an editable master;
	// Attendance is one row per employee + date (correctable);
	// Payroll is append-only, one payslip per employee + month.
	// Assets is a register whose cost/life lock once depreciation or
	// a disposal exists; Depreciation and AssetDisposals are
	// append-only. Budgets is one row per month + account. None are
	// sent to ERPNext.
	Employees: "code name phone cnic designation salary joinDate status",
	Attendance: "reference date employee status remarks",
	Payroll:
		"reference date employee month salary absentDays deduction overtime bonus net method status",
	Assets: "code name purchaseDate cost salvage lifeMonths account method status",
	Depreciation: "reference date asset month amount",
	AssetDisposals: "reference date asset proceeds method remarks",
	Budgets: "reference month account amount",
	// Phase 4E verticals. JobCards is the repair ticket (charges/
	// status/parts editable until invoiced via saleRef, then locked).
	// Campaigns stores the message text in `data` (not 120-capped).
	// RentalItems is the hire catalogue; Rentals is one contract
	// (deposit is a liability until the return settles it, then the
	// row locks). Recurring is a subscription template (item lines
	// JSON in `data`, or description + amount). None go to ERPNext.
	JobCards:
		"reference date customer device serial issue estimate charges parts status saleRef payMethod statusDate",
	Campaigns: "code name data status",
	RentalItems: "code name stockItem dailyRate deposit quantity status",
	Rentals:
		"reference date customer rentalItem quantity startDate dueDate deposit depositMethod status returnDate charges refund extraDue payMethod remarks",
	Recurring:
		"reference date customer description amount cycle nextDue status data lastGenerated",
};
// Seeded retail chart of accounts. The derived journal in accounting.mjs
// posts to these names; custom Accounts records extend the chart and may
// not reuse a seeded name. Expense account names typed on Expenses rows
// also join the chart automatically as Expense accounts.
export const seededAccounts = [
	{ code: "1000", name: "Cash in Hand", type: "Asset", group: "Cash & Bank" },
	{ code: "1010", name: "Bank", type: "Asset", group: "Cash & Bank" },
	{
		code: "1020",
		name: "Mobile Wallet",
		type: "Asset",
		group: "Cash & Bank",
	},
	{
		code: "1100",
		name: "Accounts Receivable",
		type: "Asset",
		group: "Receivables",
	},
	{
		code: "1110",
		name: "Input Tax Receivable",
		type: "Asset",
		group: "Receivables",
	},
	{ code: "1200", name: "Inventory", type: "Asset", group: "Stock" },
	{
		code: "1300",
		name: "Fixed Assets",
		type: "Asset",
		group: "Fixed Assets",
	},
	{
		code: "1310",
		name: "Accumulated Depreciation",
		type: "Asset",
		group: "Fixed Assets",
	},
	{
		code: "2000",
		name: "Accounts Payable",
		type: "Liability",
		group: "Payables",
	},
	{ code: "2100", name: "Tax Payable", type: "Liability", group: "Payables" },
	{
		code: "2110",
		name: "Gift Card Liability",
		type: "Liability",
		group: "Payables",
	},
	{
		code: "2120",
		name: "Layaway Deposits",
		type: "Liability",
		group: "Payables",
	},
	{
		code: "2130",
		name: "Salaries Payable",
		type: "Liability",
		group: "Payables",
	},
	{
		code: "2140",
		name: "Rental Deposits",
		type: "Liability",
		group: "Payables",
	},
	{ code: "3000", name: "Capital", type: "Equity", group: "Equity" },
	{ code: "3010", name: "Drawings", type: "Equity", group: "Equity" },
	{
		code: "3020",
		name: "Opening Balance Equity",
		type: "Equity",
		group: "Equity",
	},
	{ code: "4000", name: "Sales", type: "Income", group: "Income" },
	{ code: "4010", name: "Sales Returns", type: "Income", group: "Income" },
	{ code: "4020", name: "Delivery Income", type: "Income", group: "Income" },
	{
		code: "4030",
		name: "Gain on Asset Disposal",
		type: "Income",
		group: "Income",
	},
	{ code: "4040", name: "Service Income", type: "Income", group: "Income" },
	{ code: "4050", name: "Rental Income", type: "Income", group: "Income" },
	{
		code: "5000",
		name: "Cost of Goods Sold",
		type: "Expense",
		group: "Cost of Sales",
	},
	{
		code: "5010",
		name: "Discount Allowed",
		type: "Expense",
		group: "Cost of Sales",
	},
	{
		code: "5020",
		name: "Stock Adjustment",
		type: "Expense",
		group: "Cost of Sales",
	},
	{
		code: "5030",
		name: "Salaries Expense",
		type: "Expense",
		group: "Expenses",
	},
	{
		code: "5040",
		name: "Depreciation Expense",
		type: "Expense",
		group: "Expenses",
	},
	{
		code: "5050",
		name: "Loss on Asset Disposal",
		type: "Expense",
		group: "Expenses",
	},
];
export const accountTypes = [
	"Asset",
	"Liability",
	"Equity",
	"Income",
	"Expense",
];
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
	"tax",
	"group",
	"narration",
	"customer",
	"minSubtotal",
	"description",
	"bankReference",
	"matchedRef",
	"batch",
	"expiry",
	"serials",
	"warehouse",
	"branch",
	"serialTracked",
	"warrantyMonths",
	"hsCode",
	"taxId",
	"plan",
	"rider",
	"resolution",
	"resolutionDate",
	"resolutionMethod",
	"authorityNumber",
	"statusDate",
	"message",
	"cnic",
	"designation",
	// Installment schedules are generated server-side when blank;
	// Quotes/BOMs/Layaway/DigitalInvoices validate their own data.
	"data",
	"birthday",
	"anniversary",
	"serial",
	"estimate",
	"charges",
	"parts",
	"saleRef",
	"payMethod",
	"stockItem",
	"returnDate",
	"refund",
	"extraDue",
	"amount",
	"lastGenerated",
];
const key = (...parts) => JSON.stringify(parts.map((x) => x.toLowerCase()));
// Replay immutable movement snapshots, including receipts from 0.36.
// Movements come from inventoryCore.movementsOf, so transfers (out of
// one warehouse, into another) and production (components out, finished
// goods in) net into the same per-item totals as every other movement.
export function inventory(entries, allowNegative = true, previousCount = 0) {
	const items = new Map(),
		ledger = [];
	for (const r of entries)
		if (r.kind === "Items")
			items.set(key(r.code), {
				item: r.code,
				name: r.name,
				unit: r.unit,
				barcode: r.barcode,
				quantity: 0,
			});
	const movements = movementsOf(entries);
	movements.sort(
		(a, b) =>
			String(a.date || "").localeCompare(String(b.date || "")) ||
			Number(b.kind === "Opening") - Number(a.kind === "Opening"),
	);
	const balances = new Map();
	// Opening stock (per item + warehouse, possibly several batches) must
	// precede any other movement of that item in that warehouse.
	const opened = new Set(),
		moved = new Set();
	// A later policy change must still allow restocking after historical shortages.
	const added = new Set(entries.slice(previousCount));
	const affected = new Set();
	for (const r of movements) {
		const token = key(r.item),
			item = items.get(token);
		if (!item) throw Error("Standalone: Unknown stock item.");
		const place = key(r.item, r.warehouse);
		if (r.kind === "Opening") {
			if (moved.has(place))
				throw Error(
					"Standalone: Opening must be the first movement for " +
						r.item,
				);
			opened.add(place);
		} else moved.add(place);
		const delta =
			Math.round(r.received * 1e6) * (r.direction === "Out" ? -1 : 1);
		const balance = (balances.get(token) ?? 0) + delta;
		if (!Number.isSafeInteger(balance))
			throw Error("Standalone: Stock quantity exceeds precision.");
		// Transfers net to zero per item; the warehouse-level check in
		// applyRows/bill guards the source warehouse instead.
		if (added.has(r.source || r) && delta < 0 && r.kind !== "Transfers")
			affected.add(token);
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
			warehouse: r.warehouse,
			batch: r.batch || "",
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
		// One opening per item + warehouse + batch, so batched opening
		// stock can be entered lot by lot; blank batch/warehouse keeps
		// the original one-opening-per-item rule.
		if (k === "Opening")
			return key(
				k,
				r.item,
				r.warehouse || DEFAULT_WAREHOUSE,
				r.batch || "",
			);
		if (k === "Transfers") return key(k, r.reference);
		if (k === "Attendance") return key(k, r.employee, r.date);
		if (k === "Budgets") return key(k, r.month, r.account);
		if (k === "Prices") return key(k, r.list, r.item, r.unit);
		if (k === "Units") return key(k, r.item, r.unit);
		if (["Purchases", "Orders", "PurchaseReturns"].includes(k))
			return key(k, r.supplier, r.reference);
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
					val.length <=
						(field === "data" || field === "serials"
							? 20000
							: 120) &&
					!/\p{Cc}/u.test(val),
				"Check " + field,
			);
			r[field] = val;
		}
		if (kind === "Prices" || kind === "Customers") r.list ||= cfg.priceList;
		// Canonical warehouse/branch casing before identity checks, so
		// "main", "Main" and blank are the same opening/transfer place.
		if ("warehouse" in r)
			r.warehouse =
				resolveWarehouse(entries, r.warehouse) ||
				r.warehouse ||
				DEFAULT_WAREHOUSE;
		if (kind === "Transfers") {
			r.fromWarehouse =
				resolveWarehouse(entries, r.fromWarehouse) || r.fromWarehouse;
			r.toWarehouse =
				resolveWarehouse(entries, r.toWarehouse) || r.toWarehouse;
		}
		if (r.branch) r.branch = resolveBranch(entries, r.branch) || r.branch;
		const token = id(kind, r),
			existing = index.get(token);
		const unique = ["Purchases", "Orders", "PurchaseReturns"].includes(kind)
			? key(token, r.item, r.unit)
			: kind === "Transfers"
				? key(
						token,
						r.item,
						r.unit,
						r.fromWarehouse,
						r.toWarehouse,
						r.batch || "",
					)
				: token;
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
						"Journals",
						"PurchaseReturns",
						"Transfers",
						"Production",
						"Payroll",
						"Depreciation",
						"AssetDisposals",
					].includes(kind)),
			"Already recorded",
		);
		if (old && kind === "Items")
			check(old.unit === r.unit, "Base unit cannot change");
		// Status registers: only the listed fields may change on update,
		// so a quote/order/cheque cannot be quietly rewritten.
		const statusOnly = {
			Quotes: ["status"],
			Cheques: ["status", "remarks", "dueDate"],
			BankStatement: ["status", "matchedRef"],
			GiftCards: ["status"],
			Installments: ["status"],
			Layaway: [
				"status",
				"resolution",
				"resolutionDate",
				"resolutionMethod",
			],
			Delivery: ["status", "rider", "remarks", "statusDate"],
			DigitalInvoices: [
				"status",
				"attempts",
				"authorityNumber",
				"statusDate",
				"message",
			],
			// Job ticket: estimate/charges/parts move while repairing;
			// customer/device/issue lock. Once invoiced (saleRef) the
			// validation below freezes charges/status too.
			JobCards: [
				"status",
				"estimate",
				"charges",
				"parts",
				"saleRef",
				"payMethod",
				"statusDate",
			],
			// Rental contract: only the return settlement may be
			// filled in after checkout; a Returned row then locks.
			Rentals: [
				"status",
				"returnDate",
				"charges",
				"refund",
				"extraDue",
				"payMethod",
				"remarks",
			],
		}[kind];
		// Multi-line orders update line by line (matched on item/unit),
		// status only, so receiving cannot rewrite quantities or rates.
		let orderPos;
		if (old && kind === "Orders" && data.update === true) {
			orderPos = entries.findIndex(
				(e) =>
					e.kind === "Orders" &&
					key("Orders", e.supplier, e.reference) === token &&
					key(e.item, e.unit) === key(r.item, r.unit),
			);
			check(orderPos >= 0, "Order line not found");
			for (const field of columns[kind].split(" "))
				if (field !== "status")
					check(
						String(entries[orderPos][field] ?? "") === r[field],
						"Only status can change",
					);
		}
		if (old && statusOnly)
			for (const field of columns[kind].split(" "))
				if (!statusOnly.includes(field))
					check(
						String(old[field] ?? "") === r[field],
						"Only " + statusOnly.join("/") + " can change",
					);
		const statusValues = {
			Quotes: ["Open", "Converted", "Expired", "Cancelled"],
			Orders: ["Open", "Received", "Cancelled"],
			Cheques: ["Pending", "Deposited", "Cleared", "Bounced"],
			BankStatement: ["Unmatched", "Matched", "Ignored"],
			GiftCards: ["Active", "Blocked"],
			Installments: ["Active", "Cancelled"],
			Layaway: ["Active", "Completed", "Cancelled"],
			Delivery: ["Pending", "Dispatched", "Delivered", "Cancelled"],
			DigitalInvoices: ["Pending", "Submitted", "Failed"],
			Employees: ["Active", "Inactive"],
			Attendance: attendanceStatuses,
			Payroll: ["Paid", "Payable"],
			Assets: ["Active", "Disposed"],
			JobCards: [
				"Received",
				"In Progress",
				"Ready",
				"Delivered",
				"Cancelled",
			],
			Campaigns: ["Active", "Inactive"],
			RentalItems: ["Active", "Inactive"],
			Rentals: ["Out", "Returned", "Cancelled"],
			Recurring: ["Active", "Paused"],
		}[kind];
		if (statusValues)
			check(statusValues.includes(r.status), "Choose a status");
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
					if (
						["Purchases", "Orders", "PurchaseReturns"].includes(
							kind,
						)
					) {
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
						if (r.tax) {
							const tax = Math.round(
								decimal("tax", cfg.precision) * scale,
							);
							check(tax <= total, "Input tax exceeds line total");
						}
						const paid =
							kind === "Purchases"
								? Math.round(
										decimal("paid", cfg.precision) * scale,
									)
								: 0;
						r.total = total / scale;
						const invoice = invoices.get(token);
						if (!invoice)
							invoices.set(token, { first: r, total, paid });
						else {
							check(
								invoice.first.date === r.date &&
									(kind !== "Purchases" ||
										(invoice.first.method === r.method &&
											invoice.paid === paid &&
											(invoice.first.branch || "") ===
												(r.branch || ""))),
								"Repeat the same invoice date, method, paid amount and branch",
							);
							invoice.total += total;
							if (kind === "Purchases") r.paid = "";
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
		if (kind === "Accounts") {
			check(accountTypes.includes(r.type), "Choose account type");
			check(
				!seededAccounts.some(
					(a) => a.name.toLowerCase() === r.name.toLowerCase(),
				),
				"Name is a seeded account",
			);
			check(
				!entries.some(
					(e) =>
						e.kind === "Accounts" &&
						e.name.toLowerCase() === r.name.toLowerCase() &&
						key("Accounts", e.code) !== token,
				),
				"Account name already exists",
			);
		}
		if (kind === "Journals") {
			const known = new Set([
				...seededAccounts.map((a) => a.name.toLowerCase()),
				...entries
					.filter((e) => e.kind === "Accounts")
					.map((e) => e.name.toLowerCase()),
				...entries
					.filter((e) => e.kind === "Expenses" && e.account)
					.map((e) => e.account.toLowerCase()),
			]);
			check(
				known.has(r.debitAccount.toLowerCase()),
				"Unknown debit account",
			);
			check(
				known.has(r.creditAccount.toLowerCase()),
				"Unknown credit account",
			);
			check(
				r.debitAccount.toLowerCase() !== r.creditAccount.toLowerCase(),
				"Debit and credit accounts must differ",
			);
			decimal("amount", cfg.precision, true);
		}
		if (kind === "Quotes") {
			decimal("total", cfg.precision);
			if (r.customer)
				check(
					index.has(key("Customers", r.customer)),
					"Unknown customer",
				);
			let parsed;
			try {
				parsed = JSON.parse(r.data);
			} catch {
				parsed = null;
			}
			check(
				parsed &&
					Array.isArray(parsed.lines) &&
					parsed.lines.length >= 1 &&
					parsed.lines.length <= 500 &&
					parsed.lines.every(
						(l) =>
							l &&
							typeof l.item === "string" &&
							typeof l.unit === "string" &&
							Number(l.quantity) > 0,
					),
				"Check quote lines",
			);
		}
		if (kind === "Cheques") {
			check(
				["Customer", "Supplier"].includes(r.partyType),
				"Choose Customer or Supplier",
			);
			const master =
				r.partyType === "Customer" ? "Customers" : "Suppliers";
			check(index.has(key(master, r.party)), "Unknown party");
			decimal("amount", cfg.precision, true);
			check(
				/^\d{4}-\d\d-\d\d$/.test(r.dueDate) &&
					Number.isFinite(Date.parse(r.dueDate)),
				"Invalid due date",
			);
		}
		if (kind === "BankStatement") {
			// Signed amount: + money in, - money out, never zero.
			check(
				/^-?\d+(\.\d+)?$/.test(r.amount) &&
					(r.amount.split(".")[1]?.length || 0) <= cfg.precision &&
					Number(r.amount) !== 0 &&
					Math.abs(Number(r.amount)) <= 1e9,
				"Check amount",
			);
			check(
				r.status !== "Matched" || Boolean(r.matchedRef),
				"Matched lines need a book entry reference",
			);
			check(
				r.status === "Matched" || !r.matchedRef,
				"Only matched lines carry a book entry reference",
			);
		}
		if (kind === "Promotions") {
			check(
				["percent", "amount"].includes(r.type),
				"Choose percent or amount",
			);
			const value = decimal("value", cfg.precision, true);
			if (r.type === "percent")
				check(value <= 100, "Percent cannot exceed 100");
			if (r.minSubtotal) decimal("minSubtotal", cfg.precision);
			check(["Yes", "No"].includes(r.active), "Choose active Yes or No");
		}

		// Phase 4 inventory core validation: batch/expiry, serials,
		// warehouses, branches, BOMs and production runs.
		if (kind === "Items") {
			check(
				["", "Yes", "No"].includes(r.serialTracked),
				"Choose serialTracked Yes or No",
			);
			if (r.warrantyMonths)
				check(
					/^\d+$/.test(r.warrantyMonths) &&
						Number(r.warrantyMonths) <= 600,
					"Check warrantyMonths",
				);
		}
		if ("expiry" in r && r.expiry) {
			check(Boolean(r.batch), "Expiry needs a batch");
			check(
				/^\d{4}-\d\d-\d\d$/.test(r.expiry) &&
					new Date(r.expiry).toISOString().startsWith(r.expiry),
				"Invalid expiry date",
			);
		}
		if ("warehouse" in r)
			check(
				Boolean(resolveWarehouse(entries, r.warehouse)),
				"Unknown warehouse (add it under Inventory → Warehouses)",
			);
		if (kind === "Transfers") {
			check(
				Boolean(resolveWarehouse(entries, r.fromWarehouse)),
				"Unknown fromWarehouse",
			);
			check(
				Boolean(resolveWarehouse(entries, r.toWarehouse)),
				"Unknown toWarehouse",
			);
			check(
				key(r.fromWarehouse) !== key(r.toWarehouse),
				"Transfer warehouses must differ",
			);
		}
		if (r.branch)
			check(
				Boolean(resolveBranch(entries, r.branch)),
				"Unknown branch (add it under Inventory → Branches)",
			);
		const master = r.item ? entries[index.get(key("Items", r.item))] : null;
		if ("serials" in r) {
			const serials = parseSerials(r.serials);
			const tracked = master?.serialTracked === "Yes";
			const inbound =
				["Purchases", "Opening", "Production"].includes(kind) ||
				(kind === "Adjustments" && r.direction === "In");
			const outbound =
				["PurchaseReturns", "Transfers"].includes(kind) ||
				(kind === "Adjustments" && r.direction === "Out");
			if (tracked && (inbound || outbound))
				check(
					serials.length > 0,
					"Serial-tracked item: enter serial numbers",
				);
			if (serials.length) {
				check(
					new Set(serials.map((x) => x.toLowerCase())).size ===
						serials.length,
					"Duplicate serial in row",
				);
				check(
					serials.every((x) => x.length <= 60),
					"Serial number too long",
				);
				check(
					Number.isInteger(r.received) &&
						serials.length === r.received,
					"Serial count must equal quantity in base units",
				);
				const register = new Map(
					serialRegister(entries).map((row) => [
						row.serial.toLowerCase(),
						row,
					]),
				);
				const place =
					kind === "Transfers" ? r.fromWarehouse : r.warehouse;
				for (const serial of serials) {
					const existing = register.get(serial.toLowerCase());
					if (inbound)
						check(
							!existing ||
								(kind === "Adjustments" &&
									existing.status === "Adjusted out" &&
									key(existing.item) === key(r.item)),
							"Serial already recorded: " + serial,
						);
					else if (outbound) {
						check(
							existing &&
								key(existing.item) === key(r.item) &&
								existing.status === "In stock",
							"Serial not in stock: " + serial,
						);
						check(
							key(existing.warehouse) === key(place),
							"Serial " +
								serial +
								" is in warehouse " +
								existing.warehouse,
						);
					}
				}
			}
			r.serials = serials.join(",");
		}
		// A named batch on an outbound row must actually hold the stock.
		if (
			r.batch &&
			(kind === "PurchaseReturns" ||
				kind === "Transfers" ||
				(kind === "Adjustments" && r.direction === "Out"))
		) {
			const place = kind === "Transfers" ? r.fromWarehouse : r.warehouse;
			const lot = batchStock(entries).find(
				(row) =>
					key(row.item) === key(r.item) &&
					key(row.warehouse) === key(place) &&
					key(row.batch) === key(r.batch) &&
					(!r.expiry || row.expiry === r.expiry),
			);
			check(
				lot && lot.quantity >= r.received,
				"Batch " + r.batch + " does not hold enough stock",
			);
			if (!r.expiry) r.expiry = lot.expiry;
		}
		if (kind === "BOMs") {
			let parsed;
			try {
				parsed = JSON.parse(r.data);
			} catch {
				parsed = null;
			}
			const components = Array.isArray(parsed)
				? parsed
				: parsed?.components;
			check(
				Array.isArray(components) &&
					components.length >= 1 &&
					components.length <= 100,
				'Check BOM components, e.g. [{"item":"FLOUR","unit":"Kg","quantity":"2"}]',
			);
			const seenComponents = new Set();
			const normalized = components.map((component) => {
				const item = String(component?.item ?? "").trim();
				const unit = String(component?.unit ?? "").trim();
				const quantity = String(component?.quantity ?? "").trim();
				check(
					index.has(key("Items", item)),
					"Unknown BOM component " + item,
				);
				check(
					key(item) !== key(r.item),
					"BOM cannot contain its own finished item",
				);
				const factor = units.get(key(item, unit));
				check(Boolean(factor), "Unknown unit for component " + item);
				check(
					/^\d+(\.\d+)?$/.test(quantity) &&
						(quantity.split(".")[1]?.length || 0) <= 6 &&
						Number(quantity) > 0,
					"Check component quantity for " + item,
				);
				const componentMaster = entries[index.get(key("Items", item))];
				check(
					componentMaster.serialTracked !== "Yes",
					"Serial-tracked components are not supported in BOMs: " +
						item,
				);
				const token = key(item, unit);
				check(!seenComponents.has(token), "Duplicate BOM component");
				seenComponents.add(token);
				const microQty =
					BigInt(Math.round(Number(quantity) * 1e6)) *
					BigInt(Math.round(factor * 1e6));
				check(
					microQty % 1000000n === 0n,
					"Check component base quantity (6 decimals)",
				);
				return {
					item: componentMaster.code,
					unit,
					quantity,
					received: Number(microQty / 1000000n) / 1e6,
				};
			});
			r.data = JSON.stringify({ components: normalized });
		}
		if (kind === "Production") {
			const bom = entries.find(
				(e) => e.kind === "BOMs" && key(e.code) === key(r.bom),
			);
			check(Boolean(bom), "Unknown BOM");
			check(
				key(bom.item) === key(r.item),
				"Production item must be the BOM finished item " + bom.item,
			);
			const bomComponents = JSON.parse(bom.data).components;
			// Scale component quantities by finished output vs BOM output.
			const outMicro = BigInt(Math.round(r.received * 1e6));
			const bomMicro = BigInt(Math.round(bom.received * 1e6));
			const costs = averageCosts(entries, cfg.precision);
			const stock = new Map(
				warehouseStock(entries).map((row) => [
					key(row.item, row.warehouse),
					row.quantity,
				]),
			);
			const pendingByItem = new Map();
			let totalCost = 0n;
			const consumed = bomComponents.map((component) => {
				const needMicro =
					BigInt(Math.round(component.received * 1e6)) * outMicro;
				check(
					needMicro % bomMicro === 0n,
					"Production quantity does not scale BOM component " +
						component.item +
						" exactly",
				);
				const received = Number(needMicro / bomMicro) / 1e6;
				if (cfg.allowNegativeStock !== true)
					check(
						(stock.get(key(component.item, r.warehouse)) ?? 0) >=
							received,
						"Not enough " +
							component.item +
							" in warehouse " +
							r.warehouse +
							" for this production run",
					);
				const pending = pendingByItem.get(key(component.item)) || [];
				const batches = allocateFEFO(
					entries,
					component.item,
					r.warehouse,
					received,
					pending,
				).filter((part) => part.batch);
				pendingByItem.set(key(component.item), [
					...pending,
					...batches,
				]);
				const componentCost = costOf(
					costs,
					component.item,
					needMicro / bomMicro,
				);
				totalCost += componentCost;
				return {
					item: component.item,
					unit: component.unit,
					quantity: received,
					received,
					cost: Number(componentCost) / scale,
					batches,
				};
			});
			r.data = JSON.stringify({ bom: bom.code, components: consumed });
			r.cost = Number(totalCost) / scale;
		}

		// Phase 4C operations validation.
		const validDate = (field) =>
			check(
				/^\d{4}-\d\d-\d\d$/.test(r[field]) &&
					new Date(r[field]).toISOString().startsWith(r[field]),
				"Invalid " + field,
			);
		if (kind === "GiftCards") {
			decimal("amount", cfg.precision, true);
			if (r.customer)
				check(
					index.has(key("Customers", r.customer)),
					"Unknown customer",
				);
			if (r.expiry) validDate("expiry");
		}
		if (kind === "Installments") {
			check(index.has(key("Customers", r.customer)), "Unknown customer");
			const sale = entries.find(
				(e) => e.kind === "Sale" && e.reference === r.saleRef,
			);
			check(Boolean(sale), "Unknown sale " + r.saleRef);
			check(
				sale.customerCode === r.customer,
				"Plan customer must match the credit sale customer",
			);
			const total = decimal("total", cfg.precision, true);
			check(
				Math.round(total * scale) <=
					Math.round(Number(sale.balance || 0) * scale),
				"Plan total cannot exceed the sale udhaar balance",
			);
			const planned = entries
				.filter(
					(e) =>
						e.kind === "Installments" &&
						e.saleRef === r.saleRef &&
						e.status !== "Cancelled" &&
						key("Installments", e.reference) !== token,
				)
				.reduce((sum, e) => sum + minorOf(e.total, cfg.precision), 0n);
			check(
				planned + minorOf(r.total, cfg.precision) <=
					minorOf(sale.balance, cfg.precision),
				"Installment plans already cover this sale balance",
			);
			check(
				/^\d+$/.test(r.count) &&
					Number(r.count) >= 2 &&
					Number(r.count) <= 60,
				"Choose 2 to 60 installments",
			);
			check(
				["Weekly", "Monthly"].includes(r.frequency),
				"Choose Weekly or Monthly",
			);
			validDate("firstDue");
			if (!r.data) {
				r.data = JSON.stringify(
					installmentSchedule(
						minorOf(r.total, cfg.precision),
						Number(r.count),
						r.frequency,
						r.firstDue,
						cfg.precision,
					),
				);
			} else {
				let schedule;
				try {
					schedule = JSON.parse(r.data);
				} catch {
					schedule = null;
				}
				check(
					Array.isArray(schedule) &&
						schedule.length === Number(r.count) &&
						schedule.every(
							(row) =>
								/^\d{4}-\d\d-\d\d$/.test(row?.due || "") &&
								Number(row?.amount) > 0,
						) &&
						schedule.reduce(
							(sum, row) =>
								sum + minorOf(row.amount, cfg.precision),
							0n,
						) === minorOf(r.total, cfg.precision),
					"Check installment schedule",
				);
				r.data = JSON.stringify(
					schedule.map((row) => ({
						due: row.due,
						amount: formatMinor(
							minorOf(row.amount, cfg.precision),
							cfg.precision,
						),
					})),
				);
			}
		}
		if (kind === "Payments" && r.plan) {
			const plan = entries.find(
				(e) => e.kind === "Installments" && e.reference === r.plan,
			);
			check(Boolean(plan), "Unknown installment plan " + r.plan);
			check(
				r.partyType === "Customer" && plan.customer === r.party,
				"Installment payment party must be the plan customer",
			);
		}
		if (kind === "Layaway") {
			check(index.has(key("Customers", r.customer)), "Unknown customer");
			const deposit = decimal("deposit", cfg.precision, true);
			const total = decimal("total", cfg.precision, true);
			check(deposit <= total, "Deposit cannot exceed the layaway total");
			let parsed;
			try {
				parsed = JSON.parse(r.data);
			} catch {
				parsed = null;
			}
			check(
				parsed &&
					Array.isArray(parsed.lines) &&
					parsed.lines.length >= 1 &&
					parsed.lines.length <= 500 &&
					parsed.lines.every(
						(l) =>
							l &&
							typeof l.item === "string" &&
							typeof l.unit === "string" &&
							Number(l.quantity) > 0,
					),
				"Check layaway lines",
			);
			if (old && ["Completed", "Cancelled"].includes(old.status))
				check(
					r.status === old.status,
					"This layaway is already " + old.status.toLowerCase(),
				);
			if (r.status === "Completed")
				check(
					entries.some(
						(e) =>
							e.kind === "Sale" && e.layawayRef === r.reference,
					),
					"Complete a layaway from Billing/Operations so the sale is recorded",
				);
			if (r.status === "Cancelled") {
				check(
					["Refund", "Credit"].includes(r.resolution),
					"Choose Refund or Credit for the deposit",
				);
				validDate("resolutionDate");
				if (r.resolution === "Refund")
					check(
						[cfg.cash, cfg.bank].includes(r.resolutionMethod),
						"Unknown refund method",
					);
			} else
				check(
					!r.resolution && !r.resolutionDate,
					"Resolution only applies to a cancelled layaway",
				);
		}
		if (kind === "Delivery") {
			check(
				entries.some(
					(e) => e.kind === "Sale" && e.reference === r.saleRef,
				),
				"Unknown sale " + r.saleRef,
			);
			decimal("charges", cfg.precision);
		}
		if (kind === "DigitalInvoices") {
			if (old?.status === "Submitted")
				check(
					r.status === "Submitted",
					"A submitted digital invoice cannot be reopened",
				);
			check(["FBR", "PRA"].includes(r.mode), "Choose FBR or PRA");
			check(/^\d+$/.test(r.attempts), "Check attempts");
			let payload;
			try {
				payload = JSON.parse(r.data);
			} catch {
				payload = null;
			}
			check(
				payload &&
					typeof payload === "object" &&
					!Array.isArray(payload),
				"Check digital invoice payload",
			);
		}

		// Phase 4D back office validation: HR/payroll, fixed assets,
		// depreciation, disposals and budgets.
		const chartNames = () => {
			const names = new Map();
			for (const a of seededAccounts)
				names.set(a.name.toLowerCase(), a.name);
			for (const e of entries) {
				if (e.kind === "Accounts" && e.name)
					names.set(e.name.toLowerCase(), e.name);
				if (e.kind === "Expenses" && e.account)
					names.set(e.account.toLowerCase(), e.account);
			}
			return names;
		};
		if (kind === "Employees") {
			decimal("salary", cfg.precision);
			check(
				/^\d{4}-\d\d-\d\d$/.test(r.joinDate) &&
					new Date(r.joinDate).toISOString().startsWith(r.joinDate),
				"Invalid joinDate",
			);
		}
		if (kind === "Attendance")
			check(index.has(key("Employees", r.employee)), "Unknown employee");
		if (kind === "Payroll") {
			check(index.has(key("Employees", r.employee)), "Unknown employee");
			check(isMonth(r.month), "Check month (YYYY-MM)");
			check(
				monthOf(r.date) >= r.month,
				"Pay date is before the payroll month",
			);
			decimal("salary", cfg.precision);
			decimal("deduction", cfg.precision);
			decimal("overtime", cfg.precision);
			decimal("bonus", cfg.precision);
			decimal("net", cfg.precision);
			const absent = decimal("absentDays", 1);
			check(
				Number.isInteger(absent * 2) && absent <= 31,
				"Check absentDays (half days allowed)",
			);
			check(
				minorOf(r.net, cfg.precision) ===
					minorOf(r.salary, cfg.precision) -
						minorOf(r.deduction, cfg.precision) +
						minorOf(r.overtime, cfg.precision) +
						minorOf(r.bonus, cfg.precision) &&
					minorOf(r.net, cfg.precision) >= 0n,
				"Net must equal salary - deduction + overtime + bonus",
			);
			check(
				(r.method === "Payable") === (r.status === "Payable"),
				"Payable payroll needs method Payable (and the other way round)",
			);
			check(
				!entries.some(
					(e) =>
						e.kind === "Payroll" &&
						key(e.employee) === key(r.employee) &&
						e.month === r.month &&
						key("Payroll", e.reference) !== token,
				),
				"Payroll already run for " + r.employee + " in " + r.month,
			);
		}
		if (kind === "Assets") {
			check(
				/^\d{4}-\d\d-\d\d$/.test(r.purchaseDate) &&
					new Date(r.purchaseDate)
						.toISOString()
						.startsWith(r.purchaseDate),
				"Invalid purchaseDate",
			);
			const cost = decimal("cost", cfg.precision, true);
			const salvage = decimal("salvage", cfg.precision);
			check(salvage <= cost, "Salvage cannot exceed cost");
			check(
				/^\d+$/.test(r.lifeMonths) &&
					Number(r.lifeMonths) >= 1 &&
					Number(r.lifeMonths) <= 600,
				"Check lifeMonths (1 to 600)",
			);
			const canonical = chartNames().get(r.account.toLowerCase());
			check(Boolean(canonical), "Unknown asset account");
			r.account = canonical;
			check(
				[cfg.cash, cfg.bank, "Payable", "Opening"].includes(r.method),
				"Unknown payment method",
			);
			if (
				old &&
				entries.some(
					(e) =>
						["Depreciation", "AssetDisposals"].includes(e.kind) &&
						key(e.asset) === key(r.code),
				)
			)
				for (const field of [
					"purchaseDate",
					"cost",
					"salvage",
					"lifeMonths",
					"account",
					"method",
				])
					check(
						String(old[field] ?? "") === r[field],
						"Asset " + field + " locks after depreciation/disposal",
					);
		}
		if (kind === "Depreciation") {
			const asset = entries[index.get(key("Assets", r.asset))];
			check(Boolean(asset), "Unknown asset");
			check(isMonth(r.month), "Check month (YYYY-MM)");
			check(
				monthOf(r.date) >= r.month,
				"Run date is before the depreciation month",
			);
			decimal("amount", cfg.precision, true);
			check(
				minorOf(r.amount, cfg.precision) ===
					depreciationForMonth(asset, r.month, cfg.precision),
				"Amount must equal the straight-line charge for " + r.month,
			);
			check(
				!entries.some(
					(e) =>
						e.kind === "Depreciation" &&
						key(e.asset) === key(r.asset) &&
						e.month === r.month &&
						key("Depreciation", e.reference) !== token,
				),
				"Depreciation already run for " + r.asset + " in " + r.month,
			);
			const disposal = entries.find(
				(e) =>
					e.kind === "AssetDisposals" &&
					key(e.asset) === key(r.asset),
			);
			check(
				!disposal || monthOf(disposal.date) > r.month,
				"Asset was disposed in or before " + r.month,
			);
		}
		if (kind === "AssetDisposals") {
			const asset = entries[index.get(key("Assets", r.asset))];
			check(Boolean(asset), "Unknown asset");
			check(r.date >= asset.purchaseDate, "Disposal is before purchase");
			decimal("proceeds", cfg.precision);
			check(
				!entries.some(
					(e) =>
						e.kind === "AssetDisposals" &&
						key(e.asset) === key(r.asset) &&
						key("AssetDisposals", e.reference) !== token,
				),
				"Asset already disposed",
			);
		}
		if (kind === "Budgets") {
			check(isMonth(r.month), "Check month (YYYY-MM)");
			decimal("amount", cfg.precision, true);
			const canonical = chartNames().get(r.account.toLowerCase());
			check(Boolean(canonical), "Unknown budget account");
			r.account = canonical;
		}

		// Phase 4E verticals validation: job cards, campaigns,
		// rentals and recurring templates.
		if (kind === "Customers") {
			if (r.birthday) validDate("birthday");
			if (r.anniversary) validDate("anniversary");
		}
		if (kind === "JobCards") {
			check(index.has(key("Customers", r.customer)), "Unknown customer");
			if (r.estimate) decimal("estimate", cfg.precision);
			if (r.charges) decimal("charges", cfg.precision);
			if (r.statusDate) validDate("statusDate");
			if (r.payMethod)
				check(
					[cfg.cash, cfg.bank, "Credit"].includes(r.payMethod),
					"Unknown pay method",
				);
			if (old?.saleRef) {
				// Invoiced: the ticket must keep matching its sale.
				check(
					r.saleRef === old.saleRef &&
						r.charges === old.charges &&
						r.status === old.status &&
						r.payMethod === old.payMethod,
					"This job is invoiced and locked",
				);
			} else if (r.saleRef) {
				const sale = entries.find(
					(e) => e.kind === "Sale" && e.reference === r.saleRef,
				);
				check(
					Boolean(sale) && sale.serviceRef === r.reference,
					"Complete the job from Operations so the service sale is recorded",
				);
				check(r.status === "Delivered", "An invoiced job is Delivered");
			}
			if (old && ["Delivered", "Cancelled"].includes(old.status))
				check(
					r.status === old.status,
					"This job is already " + old.status.toLowerCase(),
				);
		}
		if (kind === "Campaigns") {
			check(
				Boolean(r.data) && r.data.length <= 1000,
				"Enter the campaign message (up to 1000 characters)",
			);
		}
		if (kind === "RentalItems") {
			decimal("dailyRate", cfg.precision, true);
			decimal("deposit", cfg.precision);
			check(
				/^\d+$/.test(r.quantity) &&
					Number(r.quantity) >= 1 &&
					Number(r.quantity) <= 10000,
				"Check quantity owned",
			);
			if (r.stockItem)
				check(
					index.has(key("Items", r.stockItem)),
					"Unknown stock item " + r.stockItem,
				);
		}
		if (kind === "Rentals") {
			check(index.has(key("Customers", r.customer)), "Unknown customer");
			const item = entries[index.get(key("RentalItems", r.rentalItem))];
			check(Boolean(item), "Unknown rental item");
			check(
				/^\d+$/.test(r.quantity) && Number(r.quantity) >= 1,
				"Check quantity",
			);
			validDate("startDate");
			validDate("dueDate");
			check(
				r.dueDate >= r.startDate,
				"Due date is before the start date",
			);
			decimal("deposit", cfg.precision);
			check(
				[cfg.cash, cfg.bank].includes(r.depositMethod),
				"Unknown deposit method",
			);
			if (!old || old.status === "Out") {
				// Availability: units out (excluding this contract when
				// it is being returned/cancelled) + this quantity must
				// fit what the shop owns.
				const outCount = entries
					.filter(
						(e) =>
							e.kind === "Rentals" &&
							key(e.rentalItem) === key(r.rentalItem) &&
							e.status === "Out" &&
							key("Rentals", e.reference) !== token,
					)
					.reduce((sum, e) => sum + Number(e.quantity || 1), 0);
				if (r.status === "Out")
					check(
						outCount + Number(r.quantity) <=
							Number(item.quantity || 1),
						"Only " +
							Math.max(0, Number(item.quantity || 1) - outCount) +
							" unit(s) of " +
							item.name +
							" available",
					);
			}
			if (old && old.status !== "Out")
				check(
					r.status === old.status &&
						r.returnDate === old.returnDate &&
						r.charges === old.charges &&
						r.refund === old.refund &&
						r.extraDue === old.extraDue,
					"This rental is already settled and locked",
				);
			if (r.status === "Returned") {
				validDate("returnDate");
				check(
					r.returnDate >= r.startDate,
					"Return date is before the start date",
				);
				decimal("charges", cfg.precision);
				if (r.refund) decimal("refund", cfg.precision);
				if (r.extraDue) decimal("extraDue", cfg.precision);
				// Settlement must balance exactly: deposit applied +
				// extra collected = charges, deposit = applied + refund.
				const deposit = minorOf(r.deposit, cfg.precision);
				const charges = minorOf(r.charges || "0", cfg.precision);
				const refund = minorOf(r.refund || "0", cfg.precision);
				const extra = minorOf(r.extraDue || "0", cfg.precision);
				check(
					deposit + extra === charges + refund,
					"Return settlement must balance: deposit + extra due = charges + refund",
				);
				check(refund <= deposit, "Refund cannot exceed the deposit");
				if (extra > 0n)
					check(
						[cfg.cash, cfg.bank, "Credit"].includes(r.payMethod),
						"Choose how the extra charges are paid",
					);
			} else
				check(
					!r.returnDate && !r.charges && !r.refund && !r.extraDue,
					"Return fields only apply to a returned rental",
				);
			if (r.status === "Cancelled" && old?.status === "Out")
				check(
					!r.returnDate,
					"Return the rental instead of cancelling after checkout",
				);
		}
		if (kind === "Recurring") {
			check(index.has(key("Customers", r.customer)), "Unknown customer");
			check(
				["Weekly", "Monthly"].includes(r.cycle),
				"Choose Weekly or Monthly",
			);
			validDate("nextDue");
			if (r.lastGenerated) validDate("lastGenerated");
			let lines = [];
			if (r.data) {
				try {
					lines = JSON.parse(r.data);
				} catch {
					lines = null;
				}
				check(
					Array.isArray(lines) && lines.length <= 100,
					'Check recurring lines, e.g. [{"item":"TEA","unit":"Pc","quantity":"2"}]',
				);
				for (const line of lines || []) {
					check(
						index.has(key("Items", String(line?.item ?? ""))),
						"Unknown recurring item " + (line?.item ?? ""),
					);
					check(
						Boolean(
							units.get(
								key(String(line.item), String(line.unit ?? "")),
							),
						),
						"Unknown unit for " + line.item,
					);
					check(
						Number(line.quantity) > 0,
						"Check quantity for " + line.item,
					);
				}
				r.data = JSON.stringify(
					(lines || []).map((line) => ({
						item: String(line.item),
						unit: String(line.unit),
						quantity: String(line.quantity),
					})),
				);
			}
			if (lines.length) {
				// Item templates price from the price list at
				// generation; amount stays a display estimate.
				if (r.amount) decimal("amount", cfg.precision);
			} else {
				check(
					Boolean(r.description),
					"Enter a description or item lines",
				);
				decimal("amount", cfg.precision, true);
			}
		}
		if (r.creditLimit) decimal("creditLimit", cfg.precision);
		if (r.openingBalance) decimal("openingBalance", cfg.precision);
		if (r.reorderLevel) decimal("reorderLevel", 6);
		if ("date" in r) {
			if ("method" in r)
				check(
					[
						cfg.cash,
						cfg.bank,
						...(kind === "Payroll" ? ["Payable"] : []),
					].includes(r.method),
					"Unknown payment method",
				);
			check(
				/^\d{4}-\d\d-\d\d$/.test(r.date) &&
					Number.isFinite(Date.parse(r.date)) &&
					new Date(r.date).toISOString().startsWith(r.date),
				"Invalid date",
			);
		}
		const pos = orderPos ?? existing ?? entries.length;
		entries[pos] = r;
		if (
			!["Purchases", "Orders", "PurchaseReturns", "Transfers"].includes(
				kind,
			)
		)
			register(r, pos);
	}
	for (const { first, total, paid } of invoices.values()) {
		if (!Number.isSafeInteger(total) || paid > total)
			fail("Check total and paid amount for " + first.reference);
		first.invoiceTotal = total / scale;
		if (first.kind === "Purchases")
			first.outstanding = (total - paid) / scale;
	}
	if (
		[
			"Opening",
			"Adjustments",
			"Purchases",
			"PurchaseReturns",
			"Transfers",
			"Production",
		].includes(kind)
	) {
		inventory(
			entries,
			cfg.allowNegativeStock === true,
			book.entries.length,
		);
		// Stock must also stay non-negative inside each warehouse: a
		// transfer or sale cannot spend another warehouse's stock.
		if (cfg.allowNegativeStock !== true) {
			const before = new Map(
				warehouseStock(book.entries).map((row) => [
					key(row.item, row.warehouse),
					row.quantity,
				]),
			);
			for (const row of warehouseStock(entries))
				if (
					row.quantity < 0 &&
					(before.get(key(row.item, row.warehouse)) ?? 0) >= 0
				)
					fail(
						"Negative stock for " +
							row.item +
							" in warehouse " +
							row.warehouse,
					);
		}
	}
	return { company: state.id, revision: book.revision + 1, entries };
}
