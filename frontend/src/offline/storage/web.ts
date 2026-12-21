import type Dexie from "dexie";
import type { Driver, Entry } from "./ports";

// New scoped records coexist with v18 keys without changing the persistence worker.
export function webDriver(db: Dexie, scope: string): Driver {
	if (!scope.trim()) throw new Error("Missing storage scope");
	const id = (key: string) =>
		"posa:scoped:v1:" + JSON.stringify([scope, key]);
	const table = db.table("keyval");
	return async (command) => {
		if (command.op === "read") {
			const hits = await table.bulkGet(command.keys.map(id));
			return {
				v: 1,
				rows: hits.flatMap((row, index) =>
					row ? [{ key: command.keys[index], value: row.value }] : [],
				),
			};
		}
		await db.transaction("rw", table, async () => {
			if (command.remove.length)
				await table.bulkDelete(command.remove.map(id));
			if (command.put.length)
				await table.bulkPut(
					command.put.map((row) => ({
						key: id(row.key),
						value: row.value,
					})),
				);
		});
		return { v: 1, committed: true };
	};
}

// Existing web persistence uses structured clone, worker batching and legacy mirrors.
// Do not coerce these records through the bounded JSON bridge.
export function webCache(
	db: Dexie,
	route: (key: string) => string,
	dispatch: (rows: Entry[]) => Promise<void>,
	flush: () => Promise<void>,
) {
	return {
		async read(keys: readonly string[]) {
			const groups = new Map<string, string[]>([["keyval", [...keys]]]);
			for (const key of keys) {
				const name = route(key);
				if (name === "keyval") continue;
				if (!groups.has(name)) groups.set(name, []);
				groups.get(name)!.push(key);
			}
			const primary = new Map<string, unknown>();
			const fallback = new Map<string, unknown>();
			await Promise.all(
				Array.from(groups, async ([name, list]) => {
					const rows = await db.table(name).bulkGet(list);
					const target = name === "keyval" ? fallback : primary;
					list.forEach((key, i) => {
						if (rows[i]?.value !== undefined)
							target.set(key, rows[i].value);
					});
				}),
			);
			return keys.flatMap((key) => {
				const value = primary.has(key)
					? primary.get(key)
					: fallback.get(key);
				return value === undefined ? [] : [{ key, value }];
			});
		},
		commit({
			put = [],
			remove = [],
		}: {
			put?: Entry[];
			remove?: string[];
		}) {
			if (remove.length)
				throw new Error(
					"Use protected cache clearing for legacy records",
				);
			return dispatch(put);
		},
		flush,
	};
}
