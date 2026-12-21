import { db, withDbTransaction } from "../db";

import {
	selectPrice,
	type ApplicableItemPriceQuery,
	type OfflineItemPriceRecord,
} from "../itemPriceSelection";
export type {
	ApplicableItemPriceQuery,
	OfflineItemPriceRecord,
} from "../itemPriceSelection";
const normalizeText = (value: unknown) => String(value || "").trim();
class ItemPriceRepository {
	async count() {
		return db.table("item_price_records").count();
	}

	async clear() {
		await db.table("item_price_records").clear();
	}

	async upsertMany(rows: OfflineItemPriceRecord[]) {
		const validRows = (rows || []).filter(
			(row) => row?.name && row?.price_list && row?.item_code,
		);
		if (!validRows.length) {
			return;
		}
		await db.table("item_price_records").bulkPut(validRows);
	}

	async deleteByNames(names: string[]) {
		const keys = [...new Set((names || []).filter(Boolean))];
		if (!keys.length) {
			return;
		}
		await db.table("item_price_records").bulkDelete(keys);
	}

	async deleteOutsidePriceLists(priceLists: string[]) {
		const allowed = new Set((priceLists || []).filter(Boolean));
		const table = db.table("item_price_records");
		if (!allowed.size) {
			await table.clear();
			return;
		}
		const staleNames = await table
			.filter((row) => !allowed.has(String(row.price_list || "")))
			.primaryKeys();
		if (staleNames.length) {
			await table.bulkDelete(staleNames);
		}
	}

	async replaceAll(rows: OfflineItemPriceRecord[]) {
		await withDbTransaction("rw", "item_price_records", async () => {
			await db.table("item_price_records").clear();
			await this.upsertMany(rows);
		});
	}

	async findForItem(
		priceList: string,
		itemCode: string,
	): Promise<OfflineItemPriceRecord[]> {
		if (!priceList || !itemCode) {
			return [];
		}
		return db
			.table("item_price_records")
			.where("[price_list+item_code]")
			.equals([priceList, itemCode])
			.toArray();
	}

	async findForItemAndUom(
		priceList: string,
		itemCode: string,
		uom: string,
	): Promise<OfflineItemPriceRecord[]> {
		if (!priceList || !itemCode || !uom) {
			return [];
		}
		return db
			.table("item_price_records")
			.where("[price_list+item_code+uom]")
			.equals([priceList, itemCode, uom])
			.toArray();
	}

	async findApplicableForItemAndUom(
		query: ApplicableItemPriceQuery,
	): Promise<OfflineItemPriceRecord | null> {
		const rows = await this.findForItem(
			normalizeText(query.priceList),
			normalizeText(query.itemCode),
		);

		return selectPrice(rows, query);
	}
}

export const itemPriceRepository = new ItemPriceRepository();
