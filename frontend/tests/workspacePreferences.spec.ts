// @vitest-environment jsdom

import { expect, it } from "vitest";
import {
	readRecoveryFilters, readWorkspacePreferences, workspacePreferenceKey, writeRecoveryFilters, writeWorkspacePreferences,
} from "../src/posapp/utils/workspacePreferences";

it("isolates favorites, recent modules, and the shortcut by user and company", () => {
	const key = workspacePreferenceKey("employee", "Company A");
	writeWorkspacePreferences(key, { favorites: ["inventory"], recent: ["purchase"], shortcut: "off" });
	expect(readWorkspacePreferences(key)).toEqual({ favorites: ["inventory"], recent: ["purchase"], shortcut: "off" });
	expect(readWorkspacePreferences(workspacePreferenceKey("other", "Company A")).favorites).toEqual([]);
	expect(readWorkspacePreferences(workspacePreferenceKey("employee", "Company B")).recent).toEqual([]);
	expect(workspacePreferenceKey("Guest", "Company A")).toBe("");
});

it("drops malformed preferences and falls back to the supported shortcut", () => {
	const key = workspacePreferenceKey("employee", "Company C");
	localStorage.setItem(key, JSON.stringify({
		favorites: ["inventory", "inventory", "/app/item/ITEM-A"], recent: [null, "purchase"], shortcut: "arbitrary",
	}));
	expect(readWorkspacePreferences(key)).toEqual({
		favorites: ["inventory"], recent: ["purchase"], shortcut: "alt-k",
	});
});


it("stores recovery filter settings without party search data and isolates company scopes", () => {
	const key = workspacePreferenceKey("employee", "Company D");
	const filters = { queue: "overdue", priority: "High", status: null, dueFrom: "2026-12-01", dueTo: "" };
	const withSearch = { ...filters, search: "private search term", officer: "other" };
	writeRecoveryFilters(key, withSearch);
	expect(readRecoveryFilters(key)).toEqual(filters);
	expect(localStorage.getItem(`${key}:recovery-filters`)).not.toContain("private search term");
	expect(readRecoveryFilters(workspacePreferenceKey("employee", "Company E"))).toBeNull();
});
