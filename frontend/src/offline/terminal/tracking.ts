import { getBatchAvailableStockQty } from "../../posapp/composables/pos/shared/batchAllocation";
type Row = Record<string, any>;
export function trackingOptions(item: Row, date: string, reservations: Row[]) {
	const hasBatch = Number(item?.has_batch_no) === 1,
		hasSerial = Number(item?.has_serial_no) === 1;
	if (!hasBatch && !hasSerial) return null;
	const batches = (item.batch_no_data || [])
		.filter(
			(b: Row) =>
				b.batch_no &&
				!Number(b.is_expired) &&
				(!b.expiry_date ||
					String(b.expiry_date).slice(0, 10) >= date) &&
				(!b.manufacturing_date ||
					String(b.manufacturing_date).slice(0, 10) <= date),
		)
		.map((b: Row) => ({
			name: b.batch_no,
			available:
				getBatchAvailableStockQty(b) -
				reservations
					.filter(
						(r) =>
							r.item_code === item.item_code &&
							r.batch_no === b.batch_no,
					)
					.reduce((n, r) => n + r.stock_qty, 0),
		}))
		.filter((b: Row) => b.available > 0);
	return { hasBatch, hasSerial, batches };
}
export function trackingFields(
	item: Row,
	line: Row,
	date: string,
	quantity: number,
	reservations: Row[],
) {
	const options = trackingOptions(item, date, reservations);
	if (!options) return {};
	if (!Number(item.is_stock_item))
		throw Error("Checkout: Tracked items require stock control.");
	const fields: Row = { use_serial_batch_fields: 1 };
	if (options.hasBatch) {
		const batch = options.batches.find((b: Row) => b.name === line.batch);
		if (!batch || quantity > batch.available + 1e-9)
			throw Error(
				"Checkout: Select an unexpired batch with sufficient stock.",
			);
		const source = item.batch_no_data.find(
			(b: Row) => b.batch_no === line.batch,
		);
		if (Number(source.batch_price) > 0)
			throw Error(
				"Checkout: Batch-specific pricing requires web checkout.",
			);
		fields.batch_no = batch.name;
	}
	if (options.hasSerial) {
		const serials = String(line.serials || "")
			.split(/[\r\n,]+/)
			.map((s) => s.trim())
			.filter(Boolean);
		const used = new Set(
			reservations.flatMap((r) => r.serial_no?.split("\n") || []),
		);
		const valid = new Set(
			(item.serial_no_data || [])
				.filter(
					(s: Row) =>
						!options.hasBatch || s.batch_no === fields.batch_no,
				)
				.map((s: Row) => s.serial_no),
		);
		if (
			serials.length !== quantity ||
			new Set(serials).size !== quantity ||
			serials.some((s) => used.has(s) || !valid.has(s))
		)
			throw Error(
				"Checkout: Scan one distinct available serial per stock unit in the selected batch.",
			);
		fields.serial_no = serials.join("\n");
	}
	return fields;
}
