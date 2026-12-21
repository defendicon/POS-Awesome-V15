import { describe, expect, it } from "vitest";
import { loadStartup } from "../src/platform/runtime";
const preview = {
	item_code: "A",
	item_name: "Test",
	rate: 12,
	currency: "PKR",
};
describe("portable local boot", () => {
	it("works on a host with no Electron global", async () => {
		for (const item of [null, preview]) {
			const value = { v: 1, launches: 2, preview: item };
			expect(await loadStartup({ startup: async () => value })).toEqual(
				value,
			);
		}
	});
	it("rejects invalid and unexpected host data", async () => {
		for (const value of [
			null,
			{},
			{ v: 1, launches: 0, preview: null },
			{ v: 1, launches: 1, preview: { ...preview, rate: Infinity } },
			{ v: 1, launches: 1, preview, secret: "x" },
		]) {
			await expect(
				loadStartup({ startup: async () => value }),
			).rejects.toThrow();
		}
	});
});
