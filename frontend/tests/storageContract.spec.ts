import "fake-indexeddb/auto";
import Dexie from "dexie";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { createStorage } from "../src/offline/storage/ports";
import { createCache } from "../src/offline/storage/cache";
import { catalog } from "../src/offline/storage/catalog";
import {
	itemMatchesStoredSearch,
	scoreStoredItemSearch,
} from "../src/offline/storage/itemSearch";
import { webDriver } from "../src/offline/storage/web";
import { nativeDriver } from "../src/offline/storage/native";

const require = createRequire(import.meta.url);
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
	while (cleanups.length) await cleanups.pop()!();
});

async function setup(kind: string) {
	if (kind === "web") {
		const db = new Dexie("contract-" + crypto.randomUUID());
		db.version(1).stores({ keyval: "&key" });
		cleanups.push(() => db.delete());
		return (scope: string) => createStorage(webDriver(db, scope));
	}
	const dir = mkdtempSync(join(tmpdir(), "pos-values-"));
	const { startup } = require(
		fileURLToPath(
			new URL("../../desktop-pilot/storage.cjs", import.meta.url),
		),
	);
	const { execute } = require(
		fileURLToPath(
			new URL("../../desktop-pilot/values.cjs", import.meta.url),
		),
	);
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "pilot.sqlite");
	await startup(file);
	return (scope: string) =>
		createStorage(
			nativeDriver(async (command) => execute(file, scope, command)),
		);
}

describe.each(
	Number(process.versions.node.split(".")[0]) >= 24
		? ["web", "native"]
		: ["web"],
)("%s storage", (kind) => {
	it("keeps item and customer identities separate and searches the same normalized record", async () => {
		const open = await setup(kind);
		const repo = catalog(open("warehouse-one"));
		await repo.putItems([
			{
				item_code: "X",
				item_name: "Café soap",
				item_barcode: [{ barcode: "0123" }],
				rate: 0,
			},
		]);
		await repo.putCustomers([{ name: "X", customer_name: "Sample" }]);
		const row = await catalog(open("warehouse-one")).item("X");
		expect(row?.rate).toBe(0);
		expect(itemMatchesStoredSearch(row!, "cafe", ["cafe"])).toBe(true);
		expect(scoreStoredItemSearch(row!, "0123", ["0123"])).toBe(950);
		expect(await catalog(open("warehouse-two")).item("X")).toBeNull();
		expect((await repo.customer("X"))?.customer_name).toBe("Sample");
		await repo.deleteCustomers(["X"]);
		expect(await repo.customer("X")).toBeNull();
		expect(await repo.item("X")).toEqual(row);
	});
	it("preserves missing, null, zero, false, dates, Unicode, case and exact decimal strings across reopen", async () => {
		const open = await setup(kind);
		const store = open("site/A");
		const value = {
			name: "صابن",
			rate: "123.4500000000000003",
			date: "2026-12-19",
			n: 0,
			flag: false,
			lines: [null, ""],
		};
		await store.commit({
			put: [
				{ key: "x", value },
				{ key: "X", value: null },
			],
		});
		expect(await open("site/A").read(["missing", "X", "x"])).toEqual([
			{ key: "X", value: null },
			{ key: "x", value },
		]);
		expect(await open("site/B").read(["x"])).toEqual([]);
		await store.commit({ remove: ["x"], put: [{ key: "X", value: 0 }] });
		expect(await store.read(["x", "X"])).toEqual([{ key: "X", value: 0 }]);
	});
	it("rejects lossy data and conflicting operations without partial writes", async () => {
		const store = (await setup(kind))("A");
		await store.commit({ put: [{ key: "k", value: "before" }] });
		for (const value of [
			NaN,
			undefined,
			{ lost: undefined },
			new Date(),
			Infinity,
			1n,
		]) {
			await expect(
				store.commit({ remove: ["k"], put: [{ key: "new", value }] }),
			).rejects.toThrow();
		}
		await expect(
			store.commit({ put: [{ key: "k", value: 0 }], remove: ["k"] }),
		).rejects.toThrow();
		expect(await store.read(["k", "new"])).toEqual([
			{ key: "k", value: "before" },
		]);
	});
	it("serializes writes and flushes before reading", async () => {
		const store = (await setup(kind))("A");
		const writes = [1, 2, 3].map((value) =>
			store.commit({ put: [{ key: "same", value }] }),
		);
		await store.flush();
		expect(await store.read(["same"])).toEqual([{ key: "same", value: 3 }]);
		await Promise.all(writes);
	});
});
it("rejects stale or malformed mobile bridge responses", async () => {
	const store = createStorage(
		nativeDriver(async () => ({
			v: 1,
			rows: [{ key: "other", value: 1 }],
		})),
	);
	await expect(store.read(["a"])).rejects.toThrow();
	await expect(store.commit({ remove: ["a"] })).rejects.toThrow();
});
it("never overwrites a newer edit during hydration, and coalesces writes", async () => {
	const memory = { price: 1 };
	const writes: unknown[] = [];
	const cache = createCache({
		read: async () => [{ key: "price", value: 0 }],
		commit: async (change) => {
			writes.push(change);
		},
		flush: async () => {},
	});
	const hydration = cache.hydrate(memory, ["price"]);
	memory.price = 3;
	cache.enqueue("price", 2);
	cache.enqueue("price", 3);
	await hydration;
	await cache.flush();
	expect(memory.price).toBe(3);
	expect(writes).toEqual([{ put: [{ key: "price", value: 3 }] }]);
});
it("surfaces an asynchronous write failure at the next flush", async () => {
	const cache = createCache(
		{
			read: async () => [],
			commit: async () => {
				throw Error("disk full");
			},
			flush: async () => {},
		},
		() => {},
	);
	cache.enqueue("a", 1);
	await new Promise((resolve) => setTimeout(resolve, 0));
	await expect(cache.flush()).rejects.toThrow("disk full");
});
