import type { WorkspaceDrilldown } from "../services/dashboardService";

export function deskListUrl({ doctype, filters }: WorkspaceDrilldown) {
	const slug = doctype.toLowerCase().replaceAll(" ", "-");
	const query = new URLSearchParams();
	for (const [field, value] of Object.entries(filters)) {
		query.set(
			field,
			Array.isArray(value) || typeof value === "number"
				? JSON.stringify(Array.isArray(value) ? value : ["=", value])
				: String(value),
		);
	}
	return `/app/${encodeURIComponent(slug)}?${query}`;
}
