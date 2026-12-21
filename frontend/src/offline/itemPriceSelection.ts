export type OfflineItemPriceRecord = {
	name: string;
	price_list: string;
	item_code: string;
	uom?: string | null;
	currency?: string | null;
	customer?: string | null;
	supplier?: string | null;
	buying?: number | boolean | null;
	selling?: number | boolean | null;
	price_list_rate?: number | null;
	valid_from?: string | null;
	valid_upto?: string | null;
	modified?: string | null;
	[key: string]: any;
};

export type ApplicableItemPriceQuery = {
	priceList: string;
	itemCode: string;
	uom: string;
	customer?: string | null;
	currency?: string | null;
	date?: string | null;
};

const normalizeText = (value: unknown): string => String(value || "").trim();

const isActiveOn = (
	row: OfflineItemPriceRecord,
	date: string | null | undefined,
): boolean => {
	const target = normalizeText(date).slice(0, 10);
	if (!target) return true;
	const validFrom = normalizeText(row.valid_from).slice(0, 10);
	const validUpto = normalizeText(row.valid_upto).slice(0, 10);
	return (
		(!validFrom || validFrom <= target) &&
		(!validUpto || validUpto >= target)
	);
};

export function selectPrice(
	rows: OfflineItemPriceRecord[],
	query: ApplicableItemPriceQuery,
) {
	const customer = normalizeText(query.customer);
	const currency = normalizeText(query.currency);
	// IndexedDB compound keys are case-sensitive, unlike ERPNext's usual
	// database collation. Keep item codes intact, including leading zeros.
	const uom = normalizeText(query.uom).toLowerCase();
	if (!uom) return null;
	const applicable = rows.filter((row) => {
		const rowCustomer = normalizeText(row.customer);
		const rowCurrency = normalizeText(row.currency);
		const isBuyingOnly =
			(row.buying === 1 || row.buying === true) &&
			row.selling !== 1 &&
			row.selling !== true;
		return (
			normalizeText(row.uom).toLowerCase() === uom &&
			!isBuyingOnly &&
			(!rowCustomer || (!!customer && rowCustomer === customer)) &&
			(!rowCurrency || !currency || rowCurrency === currency) &&
			isActiveOn(row, query.date)
		);
	});

	applicable.sort((left, right) => {
		const leftCustomer = normalizeText(left.customer) === customer ? 1 : 0;
		const rightCustomer =
			normalizeText(right.customer) === customer ? 1 : 0;
		if (leftCustomer !== rightCustomer) return rightCustomer - leftCustomer;
		const leftValidFrom = normalizeText(left.valid_from);
		const rightValidFrom = normalizeText(right.valid_from);
		if (leftValidFrom !== rightValidFrom) {
			return rightValidFrom.localeCompare(leftValidFrom);
		}
		return normalizeText(right.modified).localeCompare(
			normalizeText(left.modified),
		);
	});

	return applicable[0] || null;
}
