export function getInvoiceStockQuantity(item: Record<string, any>): number {
	const quantity = Number(
		item.stock_qty ??
			Number(item.qty || 0) * Number(item.conversion_factor || 1),
	);
	if (!Number.isFinite(quantity))
		throw new Error(
			"Invalid stock quantity for " + (item.item_code || "item"),
		);
	return quantity;
}
