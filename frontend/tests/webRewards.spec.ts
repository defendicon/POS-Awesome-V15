import { it, expect, vi, afterEach, beforeEach } from "vitest";
import { reserveLoyalty, consumeLoyalty, checkWebRewards } from "../src/offline/webRewards";
const doc = {
	customer: "C",
	posa_pos_opening_shift: "S",
	posa_client_request_id: "invoice-request-1234",
	currency: "PKR",
	redeem_loyalty_points: 1,
	loyalty_program: "Club",
	loyalty_points: 2,
};
const online = async ({ args }: any) => ({
	message: {
		...args,
		points: 3,
		factor: 1,
		program: "Club",
		profile: "P",
		currency: "PKR",
	},
});
beforeEach(() => {
	const storage = new Map();
	vi.stubGlobal("navigator", {
		locks: { request: (_key: string, fn: () => any) => fn() },
	});
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => storage.get(key),
		setItem: (key: string, val: string) => storage.set(key, val),
		removeItem: (key: string) => storage.delete(key),
	});
});
afterEach(() => vi.unstubAllGlobals());
it("blocks offline use when release may have succeeded", async () => {
	await reserveLoyalty(doc, "P", "U", online);
	await expect(
		reserveLoyalty(
			doc,
			"P",
			"U",
			async () => {
				throw Error("lost response");
			},
			true,
		),
	).rejects.toThrow(/lost/);
	await expect(consumeLoyalty(doc, "P", "U", true)).rejects.toThrow(/Reserve/);
	await reserveLoyalty(doc, "P", "U", async () => ({ message: { released: true } }), true);
	await expect(consumeLoyalty(doc, "P", "U", true)).rejects.toThrow(/Reserve/);
});
it("denies a foreign customer, opening, request, user and excess points", async () => {
	await reserveLoyalty(doc, "P", "U", online);
	for (const patch of [
		{ customer: "D" },
		{ posa_client_request_id: "other" },
		{ posa_pos_opening_shift: "S2" },
		{ loyalty_points: 4 },
	]) {
		await expect(consumeLoyalty({ ...doc, ...patch }, "P", "U", true)).rejects.toThrow();
	}
	await expect(consumeLoyalty(doc, "P", "Other", true)).rejects.toThrow();
	await consumeLoyalty(doc, "P", "U", true);
	await expect(consumeLoyalty(doc, "P", "U", true)).rejects.toThrow();
});
it("can release but cannot spend a previous opening's unused permit", async () => {
	await reserveLoyalty(doc, "P", "U", online);
	const next = { ...doc, posa_pos_opening_shift: "S2", posa_client_request_id: "next-invoice-request" };
	await expect(consumeLoyalty(next, "P", "U", true)).rejects.toThrow();
	const release = vi.fn(async () => ({ message: { released: true } }));
	await reserveLoyalty(next, "P", "U", release, true);
	expect(release).toHaveBeenCalledWith(
		expect.objectContaining({
			args: expect.objectContaining({ opening: "S2", request_id: doc.posa_client_request_id }),
		}),
	);
	await expect(consumeLoyalty(doc, "P", "U", true)).rejects.toThrow();
});
it("preflights both reward types but skips normal billing", async () => {
	const call = vi.fn(async () => ({ message: { available: false } }));
	await checkWebRewards({ ...doc, redeem_loyalty_points: 0 }, [], call);
	expect(call).not.toHaveBeenCalled();
	await expect(checkWebRewards(doc, [{ gift_card_code: "TEST", amount: 2 }], call)).rejects.toThrow();
	expect(call).toHaveBeenCalledWith(
		expect.objectContaining({
			args: expect.objectContaining({ cards: '["TEST"]', loyalty: 1 }),
		}),
	);
});
