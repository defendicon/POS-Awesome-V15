export function isPreview(item) {
	return (
		item !== null &&
		typeof item === "object" &&
		!Array.isArray(item) &&
		Object.keys(item).length === 4 &&
		["item_code", "item_name", "rate", "currency"].every((key) =>
			Object.hasOwn(item, key),
		) &&
		[item.item_code, item.item_name].every(
			(value) =>
				typeof value === "string" &&
				value.length > 0 &&
				value.length <= 140,
		) &&
		typeof item.currency === "string" &&
		/^[A-Z]{3}$/.test(item.currency) &&
		typeof item.rate === "number" &&
		Number.isFinite(item.rate) &&
		item.rate >= 0
	);
}
