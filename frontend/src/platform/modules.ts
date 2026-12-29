import type { Component } from "vue";
import LocalBilling from "./LocalBilling.vue";
import LocalQuotations from "./LocalQuotations.vue";
import LocalDrawer from "./LocalDrawer.vue";
import RegisterBook from "./RegisterBook.vue";
import LocalAccountingPage from "./LocalAccountingPage.vue";
import LocalERP from "./LocalERP.vue";
import LocalOperations from "./LocalOperations.vue";
import LocalHR from "./LocalHR.vue";

// Standalone module registry: the sidebar navigation and page routing
// in StandalonePanel are driven from this list. To add a module:
//   1. Build its component under frontend/src/platform/ (or reuse
//      RegisterBook with a `registerKinds` subset for register-style
//      modules).
//   2. Add one entry here (id, label, icon, page, roles, order).
//   3. If it needs records, add the kind to
//      frontend/src/offline/terminal/records.mjs `columns` (and filter
//      it in erpLink.mjs if ERPNext does not understand it).
//   4. If it needs settings, add them to the settings whitelist in
//      frontend/src/offline/terminal/standalone.mjs with defaults, and
//      a section in the Settings tabs.
// Optional modules can be switched off in Settings → Modules; the nav
// entry disappears and the page is blocked. Overview, Billing and
// Settings are always on so the store can never lock itself out.
//
// Module map (where every register lives):
//   Billing     sales only (Save quote stays as an action)
//   Quotations  quotes list, convert to sale, expire/cancel
//   Purchases   Purchases, Orders, PurchaseReturns, Suppliers
//   Inventory   Items, Units, Prices, Opening, Adjustments,
//               Inventory stock view, Batches, Serials, Warehouses,
//               WarehouseStock, Transfers, Branches, BOMs, Production,
//               Ledger, Labels
//   Parties     Customers, Suppliers, Payments (khata), Cheques,
//               Installments (qist plans also live in Operations)
//   Operations  Gift Cards, Installments, Layaway, Delivery, Jobs,
//               CRM, Rental, Recurring, Online store
//   HR          Employees, Attendance, Payroll (payslips)
//   Reports     P&L, stock valuation, party balances, tax, CSV
//   Accounting  statements + Expenses/Accounts/Journals/Promotions
//               registers
export interface StandaloneModule {
	id: string;
	label: string;
	icon: string;
	page: string;
	roles: ("admin" | "cashier")[];
	order: number;
	optional?: boolean;
	component?: Component;
	// RegisterBook subset for register-style modules.
	registerKinds?: string[];
}

export const standaloneModules: StandaloneModule[] = [
	{
		id: "overview",
		label: "Overview",
		icon: "mdi-view-dashboard-outline",
		page: "overview",
		roles: ["admin"],
		order: 1,
	},
	{
		id: "billing",
		label: "Billing",
		icon: "mdi-cash-register",
		page: "billing",
		roles: ["admin", "cashier"],
		order: 2,
		component: LocalBilling,
	},
	{
		id: "quotations",
		label: "Quotations",
		icon: "mdi-file-document-outline",
		page: "quotations",
		// Quotes were cashier-accessible from Billing; keep that access.
		roles: ["admin", "cashier"],
		order: 3,
		optional: true,
		component: LocalQuotations,
	},
	{
		id: "purchases",
		label: "Purchases",
		icon: "mdi-cart-arrow-down",
		page: "purchases",
		roles: ["admin"],
		order: 4,
		optional: true,
		component: RegisterBook,
		registerKinds: ["Purchases", "Orders", "PurchaseReturns", "Suppliers"],
	},
	{
		id: "inventory",
		label: "Inventory",
		icon: "mdi-package-variant-closed",
		page: "inventory",
		roles: ["admin"],
		order: 5,
		optional: true,
		component: RegisterBook,
		registerKinds: [
			"Items",
			"Units",
			"Prices",
			"Opening",
			"Adjustments",
			"Inventory",
			"Batches",
			"Serials",
			"Warehouses",
			"WarehouseStock",
			"Transfers",
			"Branches",
			"BOMs",
			"Production",
			"Ledger",
			"Labels",
		],
	},
	{
		id: "parties",
		label: "Parties",
		icon: "mdi-account-group-outline",
		page: "parties",
		roles: ["admin"],
		order: 6,
		optional: true,
		component: RegisterBook,
		registerKinds: [
			"Customers",
			"Suppliers",
			"Payments",
			"Cheques",
			"Installments",
		],
	},
	{
		id: "operations",
		label: "Operations",
		icon: "mdi-truck-delivery-outline",
		page: "operations",
		roles: ["admin"],
		order: 7,
		optional: true,
		component: LocalOperations,
	},
	{
		id: "hr",
		label: "HR",
		icon: "mdi-account-tie-outline",
		page: "hr",
		roles: ["admin"],
		order: 8,
		optional: true,
		component: LocalHR,
	},
	{
		id: "reports",
		label: "Reports",
		icon: "mdi-chart-box-outline",
		page: "reports",
		roles: ["admin"],
		order: 9,
		optional: true,
		component: RegisterBook,
		registerKinds: ["Reports"],
	},
	{
		id: "accounting",
		label: "Accounting",
		icon: "mdi-book-open-page-variant-outline",
		page: "accounting",
		roles: ["admin"],
		order: 10,
		optional: true,
		component: LocalAccountingPage,
	},
	{
		id: "shift",
		label: "Shift",
		icon: "mdi-clock-outline",
		page: "shift",
		roles: ["admin"],
		order: 11,
		optional: true,
		component: LocalDrawer,
	},
	{
		id: "erpnext",
		label: "ERPNext",
		icon: "mdi-sync",
		page: "ERPNext",
		roles: ["admin"],
		order: 12,
		optional: true,
		component: LocalERP,
	},
	{
		id: "settings",
		label: "Settings",
		icon: "mdi-cog-outline",
		page: "settings",
		roles: ["admin"],
		order: 13,
	},
	{
		id: "staff",
		label: "Staff",
		icon: "mdi-account-multiple-outline",
		page: "staff",
		roles: ["admin"],
		order: 14,
		optional: true,
	},
];

export const optionalModules = standaloneModules.filter((m) => m.optional);

// Stores created before the module split may have the old "records"
// module disabled; that now covers the register modules it split into.
const legacyDisabled: Record<string, string[]> = {
	records: ["purchases", "inventory", "parties", "reports"],
};

export function expandDisabled(disabled: string[] = []) {
	return [...new Set(disabled.flatMap((id) => legacyDisabled[id] || [id]))];
}

// `allowed` is the signed-in user's accessible module ids from the
// permission matrix (permissions.mjs accessibleModules). When given
// it replaces the role check, so a cashier granted e.g. Inventory in
// Staff → Permissions sees it, while the default cashier matrix
// (Billing + Quotations) matches the old role behaviour exactly.
export function visibleModules(
	role: string,
	disabled: string[] = [],
	allowed?: string[],
) {
	const off = expandDisabled(disabled);
	return standaloneModules
		.filter((m) =>
			allowed
				? allowed.includes(m.id)
				: m.roles.includes(role as "admin" | "cashier"),
		)
		.filter((m) => !m.optional || !off.includes(m.id))
		.sort((a, b) => a.order - b.order);
}

export function moduleForPage(page: string) {
	return standaloneModules.find((m) => m.page === page);
}
