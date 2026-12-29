// Advanced permissions: a per-user matrix stored on the workspace user
// record (`user.permissions`), enforced in standalone.mjs (logic ops)
// and mirrored in the renderer for navigation/button visibility.
//
// Defaults preserve pre-matrix behaviour exactly:
// - admin: everything.
// - cashier with no stored matrix: Billing + Quotations only, discount
//   limit from Settings (maxCashierDiscountPercent), refunds from
//   Settings (cashierCanRefund), nothing else. Stored `null` for
//   maxDiscountPercent / refund keeps following the store setting;
//   an explicit value overrides it for that user only.
// The admin role always resolves to full access so a store can never
// lock itself out by editing the matrix.

export const permissionModules = [
	"overview",
	"billing",
	"quotations",
	"purchases",
	"inventory",
	"parties",
	"operations",
	"hr",
	"reports",
	"accounting",
	"shift",
	"erpnext",
	"settings",
	"staff",
];

export const permissionFlags = [
	"refund",
	"editPrices",
	"viewReports",
	"viewAccounting",
	"changeSettings",
	"erase",
	"export",
	"manageStaff",
];

// Which module(s) a records kind belongs to. A save is allowed when
// the user holds any listed module (Suppliers live in Purchases and
// Parties; Installments in Parties and Operations; Budgets are
// written from Accounting and read in Reports).
export const kindModules = {
	Items: ["inventory"],
	Units: ["inventory"],
	Prices: ["inventory"],
	Opening: ["inventory"],
	Adjustments: ["inventory"],
	Warehouses: ["inventory"],
	Branches: ["inventory"],
	Transfers: ["inventory"],
	BOMs: ["inventory"],
	Production: ["inventory"],
	Purchases: ["purchases"],
	Orders: ["purchases"],
	PurchaseReturns: ["purchases"],
	Suppliers: ["purchases", "parties"],
	Customers: ["parties"],
	Payments: ["parties"],
	Cheques: ["parties"],
	Installments: ["parties", "operations"],
	Quotes: ["quotations", "billing"],
	GiftCards: ["operations"],
	Layaway: ["operations"],
	Delivery: ["operations"],
	DigitalInvoices: ["operations", "settings"],
	Expenses: ["accounting"],
	Accounts: ["accounting"],
	Journals: ["accounting"],
	Promotions: ["accounting"],
	BankStatement: ["accounting"],
	Assets: ["accounting"],
	Depreciation: ["accounting"],
	AssetDisposals: ["accounting"],
	Budgets: ["accounting", "reports"],
	JobCards: ["operations"],
	Campaigns: ["parties", "operations"],
	RentalItems: ["operations"],
	Rentals: ["operations"],
	Recurring: ["operations"],
	Employees: ["hr"],
	Attendance: ["hr"],
	Payroll: ["hr"],
};

const boolOrNull = (value) =>
	value === true ? true : value === false ? false : null;

// Whitelist/normalize a stored or submitted matrix. Unknown modules
// and flags are dropped; values are coerced to the stored shape.
export function normalizePermissions(input) {
	if (!input || typeof input !== "object" || Array.isArray(input))
		return undefined;
	const modules = Array.isArray(input.modules)
		? permissionModules.filter((id) => input.modules.includes(id))
		: undefined;
	const max = input.maxDiscountPercent;
	const maxDiscountPercent =
		max == null || max === ""
			? null
			: Number.isFinite(Number(max)) &&
				  Number(max) >= 0 &&
				  Number(max) <= 100
				? Math.round(Number(max) * 100) / 100
				: null;
	const out = {
		modules: modules ?? ["billing", "quotations"],
		maxDiscountPercent,
	};
	for (const flag of permissionFlags) out[flag] = boolOrNull(input[flag]);
	return out;
}

export function defaultPermissions(role) {
	if (role === "admin")
		return {
			modules: [...permissionModules],
			maxDiscountPercent: 100,
			refund: true,
			editPrices: true,
			viewReports: true,
			viewAccounting: true,
			changeSettings: true,
			erase: true,
			export: true,
			manageStaff: true,
		};
	return {
		modules: ["billing", "quotations"],
		maxDiscountPercent: null,
		refund: null,
		editPrices: false,
		viewReports: false,
		viewAccounting: false,
		changeSettings: false,
		erase: false,
		export: false,
		manageStaff: false,
	};
}

// Resolved permissions for a user: stored matrix over role defaults,
// with null discount/refund following the store settings.
export function effectivePermissions(user, settings = {}) {
	if (!user || user.role === "admin") return defaultPermissions("admin");
	const stored = normalizePermissions(user.permissions);
	const base = defaultPermissions(user.role);
	const merged = stored ? { ...base, ...stored } : base;
	return {
		modules: [...merged.modules],
		maxDiscountPercent:
			merged.maxDiscountPercent ??
			settings.maxCashierDiscountPercent ??
			100,
		refund: merged.refund ?? settings.cashierCanRefund === true,
		editPrices: merged.editPrices === true,
		viewReports: merged.viewReports === true,
		viewAccounting: merged.viewAccounting === true,
		changeSettings: merged.changeSettings === true,
		erase: merged.erase === true,
		export: merged.export === true,
		manageStaff: merged.manageStaff === true,
	};
}

// Module access also honours the dedicated flags, so granting the
// Reports module without "view reports" (or Settings without
// "change settings") does not open the page.
export function canAccessModule(user, settings, moduleId) {
	const perms = effectivePermissions(user, settings);
	if (!perms.modules.includes(moduleId)) return false;
	if (moduleId === "reports") return perms.viewReports;
	if (moduleId === "accounting") return perms.viewAccounting;
	if (moduleId === "settings") return perms.changeSettings;
	if (moduleId === "staff") return perms.manageStaff;
	return true;
}

export function accessibleModules(user, settings = {}) {
	return permissionModules.filter((id) =>
		canAccessModule(user, settings, id),
	);
}

// May this user save records of `kind`? Prices additionally need the
// edit-prices flag (billing itself never edits prices).
export function canSaveKind(user, settings, kind) {
	const modules = kindModules[kind];
	if (!modules) return false;
	if (!modules.some((id) => canAccessModule(user, settings, id)))
		return false;
	if (kind === "Prices")
		return effectivePermissions(user, settings).editPrices;
	return true;
}

// Reading the whole book (records op without rows) powers the
// dashboard, registers, reports, accounting and the full-book
// export. A plain cashier (Billing + Quotations) never gets it;
// billing reads go through the billing op as before.
export function canReadBook(user, settings = {}) {
	const perms = effectivePermissions(user, settings);
	if (perms.export || perms.viewReports || perms.viewAccounting) return true;
	return perms.modules.some((id) =>
		[
			"overview",
			"purchases",
			"inventory",
			"parties",
			"operations",
			"hr",
			"reports",
			"accounting",
			"shift",
		].includes(id),
	);
}
