export const workspaceModules = {
	home: {
		to: "/workspace",
		text: "Workspace Home",
		icon: "mdi-home-outline",
		group: "Overview",
	},
	dashboard: {
		to: "/dashboard",
		text: "Awesome Dashboard",
		icon: "mdi-view-dashboard-outline",
		group: "Overview",
		supervisor: true,
	},
	reports: {
		to: "/reports",
		text: "Reports",
		icon: "mdi-chart-box-outline",
		group: "Overview",
		supervisor: true,
	},
	sales: {
		to: "/pos",
		text: "POS",
		icon: "mdi-network-pos",
		group: "Operations",
		fullWidth: true,
	},
	salesDocuments: {
		to: "/sales",
		text: "Sales Documents",
		icon: "mdi-receipt-text-outline",
		group: "Operations",
	},
	payments: {
		to: "/payments",
		text: "Payments",
		icon: "mdi-credit-card-outline",
		group: "Operations",
	},
	giftCards: {
		to: "/gift-cards",
		text: "Gift Cards",
		icon: "mdi-card-account-details-outline",
		group: "Operations",
		profileField: "posa_use_gift_cards",
	},
	purchase: {
		to: "/orders",
		text: "Purchase Order",
		icon: "mdi-cart-outline",
		group: "Operations",
	},
	barcode: {
		to: "/barcode",
		text: "Barcode Printing",
		icon: "mdi-barcode",
		group: "Operations",
	},
	cash: {
		to: "/cash-movement",
		text: "Cash Movement",
		icon: "mdi-cash-sync",
		group: "Operations",
		profileField: "posa_enable_cash_movement",
	},
} as const;

type WorkspaceModule = {
	to: string;
	text: string;
	icon: string;
	group: string;
	fullWidth?: boolean;
	supervisor?: boolean;
	profileField?: string;
};

export function getWorkspaceNavigation(
	profile: Record<string, unknown> | null,
	isSupervisor: boolean,
) {
	return Object.values<WorkspaceModule>(workspaceModules).filter((module) => {
		if (module.supervisor && !isSupervisor) return false;
		if (!module.profileField) return true;
		const enabled = profile?.[module.profileField];
		return enabled === true || enabled === 1 || enabled === "1";
	});
}

export function usesWorkspaceRail(path: string | undefined) {
	return Object.values<WorkspaceModule>(workspaceModules).some(
		(module) => module.to === path && !module.fullWidth,
	);
}

export function workspaceRailPreferenceKey(
	user: string | undefined,
	profile: string,
) {
	return user && user !== "Guest"
		? `posa_workspace_rail:${encodeURIComponent(user)}:${encodeURIComponent(profile)}`
		: "";
}
