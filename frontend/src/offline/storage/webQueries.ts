import type Dexie from "dexie";

// Keep cursor-based search in the browser adapter. Never send a predicate over IPC.
export function webQueries(db: Dexie) {
	const customers = () => db.table("customers");
	return {
		async ready() {
			if (!db.isOpen()) await db.open();
		},
		async value(key: string, table: string) {
			return (await db.table(table).get(key))?.value;
		},
		count(
			table: "customers" | "item_price_records" | "pricing_rule_records",
		) {
			return db.table(table).count();
		},
		list(table: "write_queue" | "invoice_outbox" | "sync_state" | "queue") {
			return db.table(table).toArray();
		},
		queueByEntity(entity: string) {
			return db.table("write_queue").where("entity_type").equals(entity).sortBy("created_at");
		},
		customer: (name: string) => customers().get(name),
		customersByName: (names: string[]) =>
			customers().bulkGet?.(names) ?? Promise.resolve([]),
		putCustomers: (rows: any[]) => customers().bulkPut(rows),
		deleteCustomers: (names: string[]) => customers().bulkDelete(names),
		prefix: (field: string, key: string, limit: number) =>
			customers().where(field).startsWith(key).limit(limit).toArray(),
		page(
			limit: number,
			filter?: (customer: any) => boolean,
			offset?: number,
		) {
			const source = filter ? customers().filter(filter) : customers();
			return (offset === undefined ? source : source.offset(offset))
				.limit(limit)
				.toArray();
		},
		async item(scope: string, generation: string | null, code: string) {
			if (generation)
				return db
					.table("item_catalog_rows")
					.get([scope, generation, code]);
			const row = await db.table("items").get(code);
			return String(row?.profile_scope || "") === scope ? row : null;
		},
	};
}
