// Owned by one unlocked terminal. Only immutable catalog rows are indexed.
// Carts, grants, delivery state and stock reservations always come from storage.
export const normalize = (value) =>
	String(value).normalize("NFKC").toLowerCase().trim();

export function catalogIndex(store) {
	let generation;
	const resources = new Map();
	let terms = new WeakMap(),
		hydrated = new WeakMap();
	function clear() {
		generation = undefined;
		resources.clear();
		terms = new WeakMap();
		hydrated = new WeakMap();
	}
	const keyOf = (resource, row) =>
		resource === "customers" ? row.name : row.item_code;
	function group(data, row, delta) {
		const name = row.item_group;
		if (typeof name !== "string" || !name) return;
		const count = (data.groups.get(name) || 0) + delta;
		if (count) data.groups.set(name, count);
		else data.groups.delete(name);
	}
	function add(data, resource, row, position) {
		const key = keyOf(resource, row);
		if (!data.byKey.has(key)) data.byKey.set(key, []);
		data.byKey.get(key).push(row);
		data.positions.set(row, position);
		if (resource === "items") group(data, row, 1);
	}
	function table(id, resource) {
		if (generation !== id) {
			clear();
			generation = id;
		}
		if (!resources.has(resource))
			resources.set(resource, {
				pages: [],
				byKey: new Map(),
				groups: new Map(),
				positions: new Map(),
			});
		return resources.get(resource);
	}
	async function load(id, resource, number, check) {
		check();
		const data = table(id, resource);
		while (data.pages.length <= number) {
			const next = data.pages.length;
			const page = store.projectedPage
				? await store.projectedPage(id, resource, next)
				: await store.page(id, resource, next);
			check();
			if (resources.get(resource) !== data)
				throw Error("Catalog changed. Retry.");
			if (data.pages.length !== next) continue;
			for (const row of page.rows)
				add(data, resource, row, data.positions.size);
			data.pages.push(page);
		}
		return data.pages[number];
	}
	async function full(id, rows, check) {
		if (!store.hydrate) return rows;
		const missing = rows.filter((row) => !hydrated.has(row));
		if (missing.length) {
			const values = await store.hydrate(id, missing);
			check();
			if (generation !== id || values.length !== missing.length)
				throw Error("Catalog changed. Retry.");
			missing.forEach((row, i) => hydrated.set(row, values[i]));
		}
		return rows.map((row) => hydrated.get(row));
	}
	async function page(id, resource, number, check) {
		const { rows } = await load(id, resource, number, check);
		check();
		return resource === "items" || resource === "prices"
			? full(id, rows, check)
			: rows;
	}
	async function select(current, resource, keys, check) {
		check();
		const { id, meta } = current;
		const count = meta.pages[resource] || 0;
		const data = table(id, resource);
		if (count) await load(id, resource, count - 1, check);
		check();
		const rows = keys
			? [...keys]
					.flatMap((key) => data.byKey.get(key) || [])
					.sort(
						(a, b) => data.positions.get(a) - data.positions.get(b),
					)
			: data.pages.flatMap((page) => page.rows);
		return {
			rows: structuredClone(await full(id, rows, check)),
			groups: data.groups.keys(),
		};
	}
	// Journal merge preserves object identity for unchanged rows. Only change
	// key buckets after SQLite has committed, including scope-filtered removals.
	function publish(from, id, staged) {
		if (generation !== from) {
			clear();
			return;
		}
		for (const [resource, data] of resources) {
			const pages = staged.get(resource);
			if (!pages) {
				resources.delete(resource);
				continue;
			}
			// Keep positions and normalized search text for rows that stayed
			// in place. Page boundaries may move after an insert or deletion.
			const moved = new Map();
			let position = 0;
			for (const page of pages) {
				for (const row of page.rows) {
					if (data.positions.get(row) !== position)
						moved.set(row, position);
					position++;
				}
			}
			if (moved.size || position !== data.positions.size) {
				for (const [row, slot] of moved) {
					if (!data.positions.has(row))
						add(data, resource, row, slot);
					else data.positions.set(row, slot);
				}
				// Locate removed rows by checking their last known slot.
				const ordered = pages.flatMap((page) => page.rows);
				for (const [row, slot] of data.positions) {
					if (ordered[slot] === row) continue;
					data.positions.delete(row);
					const key = keyOf(resource, row);
					const bucket = data.byKey.get(key);
					if (bucket.length === 1) data.byKey.delete(key);
					else bucket.splice(bucket.indexOf(row), 1);
					if (resource === "items") group(data, row, -1);
				}
			}
			data.pages = pages;
		}
		generation = id;
	}
	function matches(row, fields, words) {
		if (!terms.has(row))
			terms.set(
				row,
				fields.map((key) => {
					const value = row[key];
					return value == null
						? ""
						: normalize(
								typeof value === "object"
									? JSON.stringify(value)
									: value,
							);
				}),
			);
		const values = terms.get(row);
		return words.every((word) =>
			values.some((value) => value.includes(word)),
		);
	}
	return { page, select, matches, clear, previous: load, publish };
}
