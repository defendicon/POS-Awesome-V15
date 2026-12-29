import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

describe("shared offline UI", () => {
	it("has no native driver, browser persistence or host imports", () => {
		for (const path of [
			"platform/LocalPilot.vue",
			"platform/StandalonePanel.vue",
			"platform/standalone.css",
			"platform/LocalLabels.vue",
			"platform/modules.ts",
			"offline/terminal/code39.mjs",
			"offline/terminal/standalone.mjs",
			"offline/terminal/sampleData.mjs",
			"platform/TerminalPanel.vue",
			"platform/CashSale.vue",
			"platform/PosCatalog.vue",
			"platform/CustomerSearch.vue",
			"offline/terminal/checkout.ts",
			"offline/terminal/sources.ts",
			"offline/terminal/totals.ts",
			"offline/terminal/promotions.ts",
			"offline/terminal/settlement.ts",
			"offline/terminal/tracking.ts",
			"offline/terminal/replay.ts",
			"offline/terminal/handover.mjs",
			"offline/sync/CoordinatorCore.ts",
			"platform/terminalHost.ts",
			"offline/terminal/prepare.mjs",
			"offline/terminal/controller.mjs",
			"offline/terminal/access.mjs",
			"offline/terminal/grant.mjs",
			"platform/runtime.ts",
			"platform/mountLocal.ts",
			"platform/preview.mjs",
			"posapp/mountPos.ts",
			"offline/storage/cache.ts",
			"offline/storage/catalog.ts",
			"offline/storage/itemSearch.ts",
			"offline/storage/ports.ts",
			"offline/storage/native.ts",
			"offline/storage/wire.mjs",
		]) {
			const source = readFileSync(
				new URL("../src/" + path, import.meta.url),
				"utf8",
			);
			expect(source, path).not.toMatch(
				/(?:\b(?:electron|desktopRuntime|posPilot|indexedDB|dexie|localStorage|better-sqlite3)\b|node:|@capacitor)/i,
			);
		}
	});
});
