import { describe, expect, it } from "vitest";
import { isReactive, reactive, ref } from "vue";
import { plainPayload } from "../src/platform/terminalHost";

describe("plainPayload transport boundary", () => {
	it("deep-converts nested Vue reactive proxies to plain objects", () => {
		// Mirrors the setup form: shallow spread of a reactive config
		// whose nested disabledModules array stays a Vue proxy and made
		// Electron IPC throw "An object could not be cloned."
		const config = ref({
			company: "Al-Noor General Store",
			disabledModules: [] as string[],
			nested: { flags: [true, false] },
		});
		const payload = plainPayload({
			op: "setup",
			settings: { ...config.value },
			name: "Felinto",
			pin: "123456",
		});
		expect(isReactive(payload.settings)).toBe(false);
		expect(isReactive(payload.settings.disabledModules)).toBe(false);
		expect(isReactive(payload.settings.nested)).toBe(false);
		expect(isReactive(payload.settings.nested.flags)).toBe(false);
		// Structured clone is what Electron IPC does with the payload.
		expect(structuredClone(payload)).toEqual(payload);
	});

	it("drops undefined fields and passes undefined through", () => {
		expect(plainPayload({ op: "status", extra: undefined })).toEqual({
			op: "status",
		});
		expect(plainPayload(undefined)).toBeUndefined();
	});

	it("does not mutate the reactive source", () => {
		const state = reactive({ lines: [{ item: "001", quantity: "1" }] });
		const copy = plainPayload(state);
		copy.lines[0].quantity = "5";
		expect(state.lines[0].quantity).toBe("1");
	});
});
