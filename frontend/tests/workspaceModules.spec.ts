import { describe, expect, it } from "vitest";
import {
	getWorkspaceNavigation,
	usesWorkspaceRail,
	workspaceRailPreferenceKey,
} from "../src/posapp/config/workspaceModules";

describe("workspace navigation", () => {
	it("keeps sales available while profile and terminal cashier load", () => {
		expect(getWorkspaceNavigation(null, false).map(({ to }) => to)).toEqual(
			["/workspace", "/pos", "/sales", "/payments", "/orders", "/barcode"],
		);
	});

	it("uses the terminal supervisor and explicit profile feature flags", () => {
		const profile = {
			posa_use_gift_cards: "0",
			posa_enable_cash_movement: "1",
		};
		const paths = getWorkspaceNavigation(profile, true).map(({ to }) => to);
		expect(paths).toContain("/dashboard");
		expect(paths).toContain("/reports");
		expect(paths).toContain("/cash-movement");
		expect(paths).not.toContain("/gift-cards");
		expect(
			getWorkspaceNavigation(profile, false).map(({ to }) => to),
		).not.toContain("/reports");
	});

	it("keeps billing, customer display and closing full width", () => {
		expect(usesWorkspaceRail("/payments")).toBe(true);
		expect(usesWorkspaceRail("/sales")).toBe(true);
		for (const path of [
			"/pos",
			"/closing",
			"/customer-display",
			undefined,
		]) {
			expect(usesWorkspaceRail(path)).toBe(false);
		}
	});

	it("scopes rail preferences by authenticated session user and profile", () => {
		expect(workspaceRailPreferenceKey("Guest", "POS")).toBe("");
		expect(workspaceRailPreferenceKey("alice", "Main POS")).toBe(
			"posa_workspace_rail:alice:Main%20POS",
		);
		expect(workspaceRailPreferenceKey("alice", "POS")).not.toBe(
			workspaceRailPreferenceKey("bob", "POS"),
		);
	});
});
