import type { Component } from "vue";
import LocalBilling from "./LocalBilling.vue";
import LocalDrawer from "./LocalDrawer.vue";
import RegisterBook from "./RegisterBook.vue";
import LocalAccounting from "./LocalAccounting.vue";
import LocalERP from "./LocalERP.vue";

// Standalone module registry: the sidebar navigation and page routing
// in StandalonePanel are driven from this list. To add a module:
//   1. Build its component under frontend/src/platform/.
//   2. Add one entry here (id, label, icon, page, roles, order).
//   3. If it needs records, add the kind to
//      frontend/src/offline/terminal/records.mjs `columns` (and filter
//      it in erpLink.mjs if ERPNext does not understand it).
//   4. If it needs settings, add them to the settings whitelist in
//      frontend/src/offline/terminal/standalone.mjs with defaults, and
//      a section in the Settings tabs.
// Optional modules can be switched off in Settings → Modules; the nav
// entry disappears and the page is blocked. Billing, overview and
// settings are always on so the store can never lock itself out.
export interface StandaloneModule {
	id: string;
	label: string;
	icon: string;
	page: string;
	roles: ("admin" | "cashier")[];
	order: number;
	optional?: boolean;
	component?: Component;
}

export const standaloneModules: StandaloneModule[] = [
	{
		id: "billing",
		label: "Billing",
		icon: "mdi-cash-register",
		page: "billing",
		roles: ["admin", "cashier"],
		order: 1,
		component: LocalBilling,
	},
	{
		id: "overview",
		label: "overview",
		icon: "mdi-view-dashboard-outline",
		page: "overview",
		roles: ["admin"],
		order: 2,
	},
	{
		id: "shift",
		label: "shift",
		icon: "mdi-clock-outline",
		page: "shift",
		roles: ["admin"],
		order: 3,
		optional: true,
		component: LocalDrawer,
	},
	{
		id: "records",
		label: "records",
		icon: "mdi-clipboard-list-outline",
		page: "records",
		roles: ["admin"],
		order: 4,
		optional: true,
		component: RegisterBook,
	},
	{
		id: "accounting",
		label: "Accounting",
		icon: "mdi-book-open-page-variant-outline",
		page: "accounting",
		roles: ["admin"],
		order: 5,
		optional: true,
		component: LocalAccounting,
	},
	{
		id: "erpnext",
		label: "ERPNext",
		icon: "mdi-sync",
		page: "ERPNext",
		roles: ["admin"],
		order: 6,
		optional: true,
		component: LocalERP,
	},
	{
		id: "settings",
		label: "settings",
		icon: "mdi-cog-outline",
		page: "settings",
		roles: ["admin"],
		order: 7,
	},
	{
		id: "staff",
		label: "staff",
		icon: "mdi-account-multiple-outline",
		page: "staff",
		roles: ["admin"],
		order: 8,
		optional: true,
	},
];

export const optionalModules = standaloneModules.filter((m) => m.optional);

export function visibleModules(role: string, disabled: string[] = []) {
	return standaloneModules
		.filter((m) => m.roles.includes(role as "admin" | "cashier"))
		.filter((m) => !m.optional || !disabled.includes(m.id))
		.sort((a, b) => a.order - b.order);
}

export function moduleForPage(page: string) {
	return standaloneModules.find((m) => m.page === page);
}
