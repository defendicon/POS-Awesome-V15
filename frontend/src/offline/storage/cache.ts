import type { StoragePort } from "./ports";

// Runtime-local cache, created once per scope. Synchronous memory ownership stays
// with the POS. Only the host knows how to write a durable batch.
export function createCache(
	storage: StoragePort,
	report: (error: unknown) => void = (error) =>
		console.error("Failed to persist offline batch", error),
) {
	const versions = new Map<string, number>();
	const pending = new Map<string, unknown>();
	const active = new Set<Promise<void>>();
	const failed = new Map<string, unknown>();
	let scheduled = false;
	function changed(key: string) {
		versions.set(key, (versions.get(key) ?? 0) + 1);
	}
	async function hydrate(
		memory: Record<string, unknown>,
		keys: readonly string[],
		fallback?: (key: string) => unknown,
	) {
		const requested = [...new Set(keys)];
		const before = requested.map((key) => versions.get(key));
		const records = new Map(
			(await storage.read(requested)).map((row) => [row.key, row.value]),
		);
		requested.forEach((key, index) => {
			if (versions.get(key) !== before[index]) return;
			const value = records.has(key) ? records.get(key) : fallback?.(key);
			if (value !== undefined) memory[key] = value;
		});
	}
	function drain() {
		scheduled = false;
		if (!pending.size) return;
		const put = Array.from(pending, ([key, value]) => ({ key, value }));
		const sent = put.map(({ key }) => versions.get(key));
		pending.clear();
		const operation = storage.commit({ put });
		active.add(operation);
		void operation.then(
			() => {
				active.delete(operation);
				put.forEach(({ key }, i) => {
					if (versions.get(key) === sent[i]) failed.delete(key);
				});
			},
			(error) => {
				active.delete(operation);
				put.forEach(({ key }, i) => {
					if (versions.get(key) === sent[i]) failed.set(key, error);
				});
				report(error);
			},
		);
	}
	function enqueue(key: string, value: unknown) {
		changed(key);
		pending.set(key, value);
		if (!scheduled) {
			scheduled = true;
			queueMicrotask(drain);
		}
	}
	async function flush() {
		do {
			drain();
			await Promise.allSettled([...active]);
			await storage.flush();
		} while (pending.size || active.size);
		if (failed.size) throw failed.values().next().value;
	}
	return { hydrate, changed, enqueue, flush };
}
