import { validateCommand, validateResponse } from "./wire.mjs";

export type Entry = { key: string; value: unknown };
export type Change = { put?: Entry[]; remove?: string[] };
export type Command =
	| { v: 1; op: "read"; keys: string[] }
	| { v: 1; op: "commit"; put: Entry[]; remove: string[] };
export type Driver = (command: Command) => Promise<unknown>;
export interface StoragePort {
	read(keys: readonly string[]): Promise<Entry[]>;
	commit(change: Change): Promise<void>;
	flush(): Promise<void>;
}

// A store is permanently bound to a host-authorized scope. Never retry on another provider.
export function createStorage(driver: Driver): StoragePort {
	let tail = Promise.resolve();
	const send = async (command: Command) => {
		validateCommand(command);
		const snapshot = JSON.parse(JSON.stringify(command)) as Command;
		const result = tail.then(async () => {
			const response = await driver(snapshot);
			validateResponse(snapshot, response);
			return response as { rows: Entry[] };
		});
		// A failed operation rejects its caller but must not poison subsequent reads.
		tail = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	};
	return {
		async read(keys) {
			return (await send({ v: 1, op: "read", keys: [...keys] })).rows;
		},
		async commit({ put = [], remove = [] }) {
			await send({ v: 1, op: "commit", put, remove });
		},
		flush: () => tail,
	};
}
