import { deriveItemSearchFields } from "./itemSearch";
import type { StoragePort } from "./ports";

type Row = Record<string, unknown>;
type Resource = "customer" | "item";
function key(resource: Resource, id: unknown) {
	if (typeof id !== "string" || !id.trim())
		throw Error("Missing record identity");
	return resource + ":" + id;
}

// Bounded pages and point reads only. A new catalog generation gets its own scope.
export function catalog(storage: StoragePort) {
	async function get(resource: Resource, id: string) {
		const [hit] = await storage.read([key(resource, id)]);
		if (!hit) return null;
		const row = hit.value as Row;
		if (!row || row[resource === "item" ? "item_code" : "name"] !== id)
			throw Error("Record identity mismatch");
		return row;
	}
	return {
		item: (code: string) => get("item", code),
		customer: (name: string) => get("customer", name),
		putItems: (items: Row[]) =>
			storage.commit({
				put: items.map((item) => ({
					key: key("item", item.item_code),
					value: deriveItemSearchFields(item),
				})),
			}),
		putCustomers: (rows: Row[]) =>
			storage.commit({
				put: rows.map((value) => ({
					key: key("customer", value.name),
					value,
				})),
			}),
		deleteCustomers: (names: string[]) =>
			storage.commit({
				remove: names.map((name) => key("customer", name)),
			}),
	};
}
