type ItemBarcodeEntry = {
	barcode?: string | null;
};

type ItemSerialEntry = {
	serial_no?: string | null;
};

type ItemBatchEntry = {
	batch_no?: string | null;
};

type SearchableItem = Record<string, any> & {
	item_code?: string | null;
	item_name?: string | null;
	item_barcode?: string | ItemBarcodeEntry[] | null;
	barcodes?: unknown[];
	barcodes_lc?: unknown[];
	name_keywords?: unknown[];
	name_keywords_lc?: unknown[];
	serial_no_data?: ItemSerialEntry[] | null;
	serials?: unknown[];
	batch_no_data?: ItemBatchEntry[] | null;
	batches?: unknown[];
};

export const normalizeSearchValue = (value: unknown): string =>
	String(value || "")
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.trim();

const uniqueStrings = (values: unknown[]): string[] =>
	Array.from(
		new Set(
			values.map((value) => String(value || "").trim()).filter(Boolean),
		),
	);

export const deriveItemSearchFields = (
	item: SearchableItem | null | undefined,
) => {
	const safeItem: SearchableItem = item || {};

	const getBarcodes = (): string[] => {
		const values: unknown[] = [];
		if (Array.isArray(safeItem.item_barcode)) {
			values.push(
				...safeItem.item_barcode
					.map((barcodeEntry) => barcodeEntry?.barcode)
					.filter((barcode): barcode is string => Boolean(barcode)),
			);
		} else if (safeItem.item_barcode) {
			values.push(String(safeItem.item_barcode));
		}
		if (Array.isArray(safeItem.barcodes)) {
			values.push(
				...safeItem.barcodes
					.map((entry: any) =>
						entry && typeof entry === "object"
							? entry.barcode
							: entry,
					)
					.filter(Boolean),
			);
		}
		return uniqueStrings(values);
	};

	const getNameKeywords = (): string[] => {
		const values = [
			safeItem.item_name,
			safeItem.retailmind_short_name,
			safeItem.brand,
			safeItem.item_group,
			safeItem.retailmind_old_pos_pack,
			safeItem.retailmind_old_pos_company_code,
			safeItem.retailmind_old_pos_generic_code,
			safeItem.retailmind_old_pos_generic_name,
			safeItem.retailmind_old_pos_rack,
		];
		if (Array.isArray(safeItem.name_keywords)) {
			values.push(...safeItem.name_keywords);
		}
		return uniqueStrings(
			values.flatMap((value) => {
				const normalized = normalizeSearchValue(value);
				return normalized ? normalized.split(/\s+/) : [];
			}),
		);
	};

	const getSerials = (): string[] => {
		if (Array.isArray(safeItem.serial_no_data)) {
			return safeItem.serial_no_data
				.map((serialEntry) => serialEntry?.serial_no)
				.filter((serial): serial is string => Boolean(serial));
		}
		if (Array.isArray(safeItem.serials)) {
			return safeItem.serials
				.map((serial) => String(serial))
				.filter(Boolean);
		}
		return [];
	};

	const getBatches = (): string[] => {
		if (Array.isArray(safeItem.batch_no_data)) {
			return safeItem.batch_no_data
				.map((batchEntry) => batchEntry?.batch_no)
				.filter((batch): batch is string => Boolean(batch));
		}
		if (Array.isArray(safeItem.batches)) {
			return safeItem.batches
				.map((batch) => String(batch))
				.filter(Boolean);
		}
		return [];
	};

	const barcodes = getBarcodes();
	const nameKeywords = getNameKeywords();
	const itemCodeLc = normalizeSearchValue(safeItem.item_code);
	const itemNameLc = normalizeSearchValue(safeItem.item_name);
	const barcodesLc = barcodes.map(normalizeSearchValue).filter(Boolean);
	const nameKeywordsLc = nameKeywords
		.map(normalizeSearchValue)
		.filter(Boolean);

	return {
		...safeItem,
		item_code_lc: itemCodeLc,
		item_name_lc: itemNameLc,
		barcodes,
		barcodes_lc: barcodesLc,
		name_keywords: nameKeywords,
		name_keywords_lc: nameKeywordsLc,
		serials: getSerials(),
		batches: getBatches(),
		search_text: [itemCodeLc, itemNameLc, ...barcodesLc, ...nameKeywordsLc]
			.filter(Boolean)
			.join(" "),
	};
};

export const itemMatchesStoredSearch = (
	item: Record<string, any>,
	term: string,
	terms: string[],
) => {
	const itemName = item.item_name_lc || normalizeSearchValue(item.item_name);
	const itemCode = item.item_code_lc || normalizeSearchValue(item.item_code);
	const searchText = item.search_text || "";
	const barcodes = Array.isArray(item.barcodes_lc)
		? item.barcodes_lc
		: Array.isArray(item.barcodes)
			? item.barcodes.map(normalizeSearchValue)
			: [];

	const nameMatch =
		itemName && terms.every((token) => itemName.includes(token));
	const codeMatch = itemCode && itemCode.includes(term);
	const barcodeMatch = barcodes.some((barcode) => barcode.includes(term));
	const textMatch =
		searchText && terms.every((token) => searchText.includes(token));

	return Boolean(nameMatch || codeMatch || barcodeMatch || textMatch);
};

export const scoreStoredItemSearch = (
	item: Record<string, any>,
	term: string,
	terms: string[],
) => {
	const itemName = item.item_name_lc || normalizeSearchValue(item.item_name);
	const itemCode = item.item_code_lc || normalizeSearchValue(item.item_code);
	const barcodes = Array.isArray(item.barcodes_lc)
		? item.barcodes_lc
		: Array.isArray(item.barcodes)
			? item.barcodes.map(normalizeSearchValue)
			: [];
	const nameKeywords = Array.isArray(item.name_keywords_lc)
		? item.name_keywords_lc
		: Array.isArray(item.name_keywords)
			? item.name_keywords.map(normalizeSearchValue)
			: [];

	if (itemCode === term) return 1000;
	if (barcodes.includes(term)) return 950;
	if (itemCode.startsWith(term)) return 800;
	if (itemName.startsWith(term)) return 700;
	if (
		terms.length &&
		terms.every((token) =>
			nameKeywords.some((keyword) => keyword.startsWith(token)),
		)
	) {
		return 650;
	}
	return 100;
};
