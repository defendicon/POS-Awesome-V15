// A checkpoint becomes durable only with its complete catalog generation.
const fields = {
	items: "item_code",
	customers: "name",
	prices: "name",
	stock: "item_code",
	rules: "rule_name",
};
const valid = (ok) => {
	if (!ok) throw Error("Incomplete catalog change window. Retry sync.");
};
const integer = (n) => Number.isSafeInteger(n) && n >= 0;

export async function changeWindow(call, context, saved, versions) {
	const args = {
		opening: context.opening,
		pos_profile: context.profile.name,
	};
	let head;
	do {
		head = await call("checkpoint", args);
		if (head?.fallback === true) return {};
		valid(
			typeof head?.epoch === "string" &&
				head.epoch &&
				integer(head.batch) &&
				typeof head.more === "boolean",
		);
	} while (head.more);
	const checkpoint = { epoch: head.epoch, batch: head.batch };
	const last = saved?.checkpoint;
	if (
		!last ||
		last.epoch !== head.epoch ||
		!integer(last.batch) ||
		last.batch > head.batch ||
		head.batch - last.batch > 256 ||
		Object.keys(versions).some(
			(k) =>
				saved.schemas?.[k] !== versions[k] ||
				!integer(saved.pages?.[k]) ||
				!saved.pages[k] ||
				!integer(saved.counts?.[k]),
		)
	)
		return { checkpoint };
	const reload = new Set(),
		patches = [];
	let position = [last.batch, 0];
	while (last.batch < head.batch) {
		const patch = await call("changes", {
			...args,
			epoch: head.epoch,
			start: last.batch,
			end: head.batch,
			position,
		});
		if (patch?.reset === true) return { checkpoint };
		valid(Array.isArray(patch?.reload));
		for (const key of Object.keys(fields)) {
			valid(
				Array.isArray(patch.rows?.[key]) &&
					Array.isArray(patch.removed?.[key]) &&
					patch.removed[key].every((hash) =>
						/^[a-f0-9]{64}$/.test(hash),
					),
			);
		}
		for (const key of patch.reload) {
			valid(["payments", "currencies"].includes(key));
			reload.add(key);
		}
		patches.push(patch);
		if (patch.next === null) break;
		const next = patch.next;
		valid(
			Array.isArray(next) &&
				next.length === 2 &&
				next.every(integer) &&
				next[0] <= head.batch &&
				(next[0] > position[0] ||
					(next[0] === position[0] && next[1] > position[1])),
		);
		position = next;
	}
	return { checkpoint, patches, reload };
}

async function digest(key) {
	const bytes = await globalThis.crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(key),
	);
	return Array.from(new Uint8Array(bytes), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}

export async function mergeRows(resource, saved, previous, patches) {
	const field = fields[resource];
	let rows = [];
	for (let page = 0; page < saved.pages[resource]; page++) {
		const chunk = await previous(resource, page);
		valid(
			chunk?.resource === resource &&
				chunk.page === page &&
				Array.isArray(chunk.rows),
		);
		rows.push(...chunk.rows);
	}
	valid(rows.length === saved.counts[resource]);
	let downloaded = 0;
	if (!field) return { rows, downloaded };
	// Replace a whole rule including targets removed since the last refresh.
	const groups = new Map();
	const add = (map, row) => {
		const id = row?.[field];
		valid(typeof id === "string" && id);
		if (!map.has(id)) map.set(id, []);
		else valid(resource === "rules");
		map.get(id).push(row);
	};
	for (const row of rows) add(groups, row);
	let hashes;
	for (const patch of patches) {
		const removed = patch.removed[resource];
		if (removed.length) {
			hashes ??= new Map();
			for (const id of groups.keys()) {
				if (!hashes.has(id)) hashes.set(id, await digest(id));
			}
			const deleted = new Set(removed);
			for (const [id, hash] of hashes)
				if (deleted.has(hash)) groups.delete(id);
		}
		const incoming = new Map();
		for (const row of patch.rows[resource]) add(incoming, row);
		for (const [key, values] of incoming) groups.set(key, values);
		downloaded += patch.rows[resource].length;
	}
	rows = Array.from(groups.values()).flat();
	if (
		resource === "items" ||
		resource === "customers" ||
		resource === "stock"
	)
		rows.sort((a, b) => a[field].localeCompare(b[field]));
	return { rows, downloaded };
}
