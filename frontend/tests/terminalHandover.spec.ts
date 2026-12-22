// @vitest-environment jsdom
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import {
	detectWindowsOwner, recoverTill, freezeTill,
	resumeTill,
	stopped,
} from "../src/posapp/services/terminalHandover";
const { clearCheck, prepare, query, call } = vi.hoisted(() => ({
	clearCheck: vi.fn(),
	prepare: vi.fn(),
	query: vi.fn(),
	call: vi.fn(),
}));
vi.mock("../src/posapp/services/safeRefresh", () => ({
	prepareSafeRefresh: prepare,
}));
vi.mock("../src/offline/db", () => ({
	db: {},
	assertOfflineDataCanBeCleared: clearCheck,
}));
vi.mock("../src/offline/storage/webQueries", () => ({
	webQueries: () => ({
		list: async () => [
			{
				status: "acknowledged",
				invoice_name: "INV-A",
				invoice: { posa_pos_opening_shift: "S", pos_profile: "P" },
				acknowledged_at: "2025-12-01",
			},
			{
				status: "acknowledged",
				invoice_name: "OTHER",
				invoice: { posa_pos_opening_shift: "other", pos_profile: "P" },
				acknowledged_at: "2026-01-01",
			},
		],
	}),
}));
const clean = {
	pendingInvoices: 0,
	pendingOtherWrites: 0,
	hasCart: false,
	savedCarts: 0,
	submissionIntents: 0,
};
const session = { opening: "S", user: "T", profile: "P" };
beforeEach(() => {
	vi.resetAllMocks();
	localStorage.clear();
	sessionStorage.clear();
	Object.defineProperty(navigator, "locks", {
		configurable: true,
		value: { query },
	});
	query.mockResolvedValue({ held: [{ name: "posa-open-till" }] });
	vi.stubGlobal("frappe", { session: { user: "T" }, call });
	call.mockImplementation(async ({ type }) => ({
		message: { ...session, state: type === "GET" ? "Web" : "Ready" },
	}));
	prepare.mockResolvedValue(clean);
});
afterEach(() => {
	vi.unstubAllGlobals();
	localStorage.clear();
	Reflect.deleteProperty(navigator, "locks");
});
it("blocks concurrent tabs, unavailable server, unreadable storage and pending queues", async () => {
	query.mockResolvedValueOnce({
		held: [{ name: "posa-open-till" }, { name: "posa-open-till" }],
	});
	await expect(freezeTill(() => false)).rejects.toThrow(/tabs/);
	call.mockRejectedValueOnce(Error("unreachable"));
	await expect(freezeTill(() => false)).rejects.toThrow("unreachable");
	clearCheck.mockRejectedValueOnce(Error("unreadable"));
	await expect(freezeTill(() => false)).rejects.toThrow("unreadable");
	prepare.mockResolvedValueOnce({ ...clean, pendingOtherWrites: 1 });
	await expect(freezeTill(() => false)).rejects.toThrow(/unsynced/);
	expect(stopped()).toBe(false);
	expect(call.mock.calls.some(([req]) => req.type === "POST")).toBe(false);
});
it("never transfers data and keeps the original paused while Windows owns the opening", async () => {
	expect(await freezeTill(() => false)).toBe("S");
	expect(JSON.parse(call.mock.calls[1][0].args.report)).toEqual({
		...clean,
		lastAcknowledged: "INV-A",
	});
	expect(stopped()).toBe(true);
	call.mockResolvedValueOnce({ message: { ...session, state: "Native" } });
	await expect(resumeTill()).rejects.toThrow(/Release/);
	expect(stopped()).toBe(true);
});
it("an interrupted final request keeps the old till paused", async () => {
	call.mockResolvedValueOnce({
		message: { ...session, state: "Web" },
	}).mockRejectedValueOnce(Error("lost reply"));
	await expect(freezeTill(() => false)).rejects.toThrow(/lost reply/);
	expect(stopped()).toBe(true);
});

it("detects direct Windows ownership in a new browser and refuses stale retirement",async()=>{
const owner={...session,state:"Native",marker:"current"};
call.mockResolvedValue({message:owner});
expect(await detectWindowsOwner()).toEqual(owner);
expect(stopped()).toBe(true);
await expect(recoverTill("S","previous","retired old PC")).rejects.toThrow(/original/);
expect(call.mock.calls.every(([args])=>args.type==="GET")).toBe(true);
expect(stopped()).toBe(true);
});

it("resumes only the matching paused browser after independent registration", async () => {
	await freezeTill(() => false);
	const active = { ...session, state: "Web", independent: true };
	call.mockResolvedValueOnce({ message: { ...active, opening: "other" } });
	await detectWindowsOwner();
	expect(stopped()).toBe(true);
	call.mockResolvedValueOnce({ message: active });
	await detectWindowsOwner();
	expect(stopped()).toBe(false);
});
