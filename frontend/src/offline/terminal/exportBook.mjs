import { columns } from "./records.mjs";
import {
	accountBalances,
	balanceSheet,
	journalEntries,
	journalProfitAndLoss,
	trialBalance,
} from "./accounting.mjs";
import { partyBalances, stockReport, taxSummary } from "./reports.mjs";

// Accountant handover pack: the whole local book as one multi-sheet
// workbook. `exportSheets` is a pure function returning
// [{ name, rows: [[cell, ...], ...] }] so it can be unit-tested and
// reused for CSV; `xlsxBytes` renders those sheets as a real .xlsx
// (Office Open XML in a stored ZIP) with no new dependency — the repo
// only ships read-excel-file, which cannot write. Numbers stay numbers
// so the accountant can sum columns; text is inlineStr, which Excel,
// LibreOffice and Google Sheets all read.

const num = (value) => {
	const n = Number(value ?? 0);
	return Number.isFinite(n) ? n : 0;
};
const text = (value) => (value == null ? "" : String(value));

export function exportSheets(entries, settings = {}, generatedAt = "") {
	const precision = settings.precision ?? 2;
	const options = {
		cashMethod: settings.cash,
		bankMethod: settings.bank,
	};
	const sheets = [];
	const add = (name, header, rows) =>
		sheets.push({ name, rows: [header, ...rows] });

	const sales = entries.filter((r) => ["Sale", "Return"].includes(r.kind));
	add(
		"README",
		["POS Awesome standalone — accountant handover pack"],
		[
			["Company", text(settings.company)],
			["Currency", text(settings.currency)],
			["Generated", generatedAt],
			["Records", entries.length],
			[],
			["Sheet", "Contents"],
			["Sales", "Every sale and return (one row per receipt)"],
			["Sale Lines", "Item lines of every sale and return"],
			["Journal", "Derived double-entry journal (day book)"],
			["Trial Balance", "Debit/credit balances per account"],
			["Profit & Loss", "Income and expenses from the journal"],
			["Balance Sheet", "Assets, liabilities and equity"],
			["Chart of Accounts", "All accounts with debit/credit totals"],
			["Customer Balances", "Khata receivables with ageing"],
			["Supplier Balances", "Payables with ageing"],
			["Stock", "Stock on hand valued at weighted-average cost"],
			["Tax Summary", "Output tax less purchase input tax"],
			["<Register>", "One sheet per register, exactly as recorded"],
		],
	);
	add(
		"Sales",
		[
			"Date", "Reference", "Kind", "Customer", "Customer code",
			"Gross", "Discount", "Tax", "Total", "Cash paid", "Bank paid",
			"Balance due", "Cashier",
		],
		sales.map((r) => [
			text(r.date), text(r.reference), r.kind, text(r.customer),
			text(r.customerCode), num(r.gross), num(r.discount), num(r.tax),
			num(r.total), num(r.due) - num(r.balance), num(r.bank),
			num(r.balance), text(r.cashier),
		]),
	);
	add(
		"Sale Lines",
		["Date", "Reference", "Kind", "Item", "Name", "Unit", "Quantity", "Rate", "Amount"],
		sales.flatMap((r) =>
			(r.lines || []).map((line) => [
				text(r.date), text(r.reference), r.kind, text(line.item),
				text(line.name), text(line.unit), num(line.quantity),
				num(line.rate), num(line.amount),
			]),
		),
	);
	add(
		"Journal",
		["Date", "Reference", "Source", "Account", "Debit", "Credit", "Narration"],
		journalEntries(entries, precision, options).map((r) => [
			r.date, r.reference, r.kind, r.account, r.debit, r.credit, r.narration,
		]),
	);
	const trial = trialBalance(entries, precision, options);
	add(
		"Trial Balance",
		["Code", "Account", "Type", "Group", "Debit balance", "Credit balance"],
		[
			...trial.rows.map((r) => [
				r.code, r.name, r.type, r.group, r.debitBalance, r.creditBalance,
			]),
			["", "TOTAL", "", "", trial.totalDebit, trial.totalCredit],
		],
	);
	const pl = journalProfitAndLoss(entries, precision, options);
	add(
		"Profit & Loss",
		["Section", "Account", "Amount"],
		[
			...pl.income.map((r) => ["Income", r.account, r.amount]),
			["Income", "Total income", pl.totalIncome],
			...pl.expenses.map((r) => ["Expenses", r.account, r.amount]),
			["Expenses", "Total expenses", pl.totalExpenses],
			["", "Net profit", pl.netProfit],
		],
	);
	const sheet = balanceSheet(entries, precision, options);
	const section = (label, rows, total) => [
		...rows.map((r) => [label, r.account, r.amount]),
		[label, "Total " + label.toLowerCase(), total],
	];
	add(
		"Balance Sheet",
		["Section", "Account", "Amount"],
		[
			...section("Assets", sheet.assets, sheet.totalAssets),
			...section("Liabilities", sheet.liabilities, sheet.totalLiabilities),
			...section("Equity", sheet.equity, sheet.totalEquity),
			["", "Balanced", sheet.balanced ? "Yes" : "No"],
		],
	);
	add(
		"Chart of Accounts",
		["Code", "Account", "Type", "Group", "Debit", "Credit", "Balance (Dr +)"],
		accountBalances(entries, precision, options).map((r) => [
			r.code, r.name, r.type, r.group, r.debit, r.credit, r.balance,
		]),
	);
	const parties = partyBalances(entries, precision);
	const ageingCols = ["0-30", "31-60", "61-90", "90+"];
	const ageingKeys = ["current", "d31_60", "d61_90", "over90"];
	add(
		"Customer Balances",
		["Code", "Customer", "Opening", "Credit sales", "Payments", "Balance", ...ageingCols],
		[
			...parties.customers.map((r) => [
				r.code, r.name, r.opening, r.creditSales, r.payments, r.balance,
				...ageingKeys.map((bucket) => num(r.ageing?.[bucket])),
			]),
			["", "TOTAL RECEIVABLES", "", "", "", parties.totalReceivables],
		],
	);
	add(
		"Supplier Balances",
		[
			"Code", "Supplier", "Opening", "Purchases", "Returns", "Paid",
			"Payments", "Balance", ...ageingCols,
		],
		[
			...parties.suppliers.map((r) => [
				r.code, r.name, r.opening, r.purchases, r.returns, r.paid,
				r.payments, r.balance,
				...ageingKeys.map((bucket) => num(r.ageing?.[bucket])),
			]),
			["", "TOTAL PAYABLES", "", "", "", "", "", parties.totalPayables],
		],
	);
	const stock = stockReport(entries, precision);
	add(
		"Stock",
		["Item", "Name", "Unit", "Quantity", "Average cost", "Value", "Low stock"],
		[
			...stock.map((r) => [
				text(r.item), text(r.name), text(r.unit),
				num(r.quantity), num(r.avgCost),
				num(r.value), r.low ? "Yes" : "",
			]),
			[
				"", "TOTAL STOCK VALUE", "", "", "",
				stock.reduce((sum, r) => sum + num(r.value), 0),
			],
		],
	);
	const tax = taxSummary(entries, precision);
	add(
		"Tax Summary",
		["", "Amount"],
		[
			["Output tax (sales)", num(tax.outputTax ?? tax.output)],
			["Input tax (purchases)", tax.inputTax == null ? "Not recorded" : tax.inputTax],
			["Net tax payable", num(tax.netTax ?? tax.net)],
		],
	);
	// One sheet per register, exactly as recorded, so nothing in the
	// book is missing from the handover.
	for (const [kind, fields] of Object.entries(columns)) {
		const rows = entries.filter((r) => r.kind === kind);
		const cols = fields.split(" ");
		add(
			kind,
			cols,
			rows.map((r) =>
				cols.map((field) => {
					const value = r[field];
					// Keep numeric register fields summable, but never
					// turn codes/references/phone numbers into numbers.
					return /^(amount|rate|paid|quantity|factor|total|value|openingBalance|creditLimit|tax|minSubtotal|reorderLevel)$/.test(
						field,
					) && value !== "" && value != null
						? num(value)
						: text(value);
				}),
			),
		);
	}
	return sheets;
}

// --- Minimal XLSX writer (stored ZIP + inline strings) ---------------
const crcTable = (() => {
	const table = new Int32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c;
	}
	return table;
})();
function crc32(bytes) {
	let crc = -1;
	for (const byte of bytes)
		crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
	return (crc ^ -1) >>> 0;
}
const escapeXml = (value) =>
	String(value)
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
const columnName = (index) => {
	let name = "";
	for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
		name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
	return name;
};
function sheetXml(rows) {
	const body = rows
		.map((row, r) => {
			const cells = row
				.map((cell, c) => {
					if (cell === "" || cell == null) return "";
					const ref = columnName(c) + (r + 1);
					return typeof cell === "number" && Number.isFinite(cell)
						? `<c r="${ref}"><v>${cell}</v></c>`
						: `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
				})
				.join("");
			return `<row r="${r + 1}">${cells}</row>`;
		})
		.join("");
	return (
		'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
		'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
		`<sheetData>${body}</sheetData></worksheet>`
	);
}
function zipStore(files) {
	// files: [{ name, bytes: Uint8Array }] stored uncompressed.
	const encoder = new TextEncoder();
	const chunks = [];
	const central = [];
	let offset = 0;
	const push = (bytes) => {
		chunks.push(bytes);
		offset += bytes.length;
	};
	for (const file of files) {
		const name = encoder.encode(file.name);
		const crc = crc32(file.bytes);
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true);
		local.setUint16(6, 0x0800, true); // UTF-8 names
		local.setUint32(14, crc, true);
		local.setUint32(18, file.bytes.length, true);
		local.setUint32(22, file.bytes.length, true);
		local.setUint16(26, name.length, true);
		const start = offset;
		push(new Uint8Array(local.buffer));
		push(name);
		push(file.bytes);
		const entry = new DataView(new ArrayBuffer(46));
		entry.setUint32(0, 0x02014b50, true);
		entry.setUint16(4, 20, true);
		entry.setUint16(6, 20, true);
		entry.setUint16(8, 0x0800, true);
		entry.setUint32(16, crc, true);
		entry.setUint32(20, file.bytes.length, true);
		entry.setUint32(24, file.bytes.length, true);
		entry.setUint16(28, name.length, true);
		entry.setUint32(42, start, true);
		central.push(new Uint8Array(entry.buffer), name);
	}
	const centralStart = offset;
	for (const chunk of central) push(chunk);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, files.length, true);
	end.setUint16(10, files.length, true);
	end.setUint32(12, offset - centralStart, true);
	end.setUint32(16, centralStart, true);
	push(new Uint8Array(end.buffer));
	const out = new Uint8Array(offset);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.length;
	}
	return out;
}

export function xlsxBytes(sheets) {
	const encoder = new TextEncoder();
	const names = sheets.map((sheet, i) => {
		// Excel sheet names: max 31 chars, no []:*?/\ and unique.
		let name =
			String(sheet.name).replace(/\[|\]|:|\*|\?|\/|\\/g, " ").slice(0, 31) ||
			"Sheet";
		if (sheets.slice(0, i).some((s) => s.name === name))
			name = (name.slice(0, 28) + " " + (i + 1)).slice(0, 31);
		return name;
	});
	const files = [
		{
			name: "[Content_Types].xml",
			bytes: encoder.encode(
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
					'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
					'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
					'<Default Extension="xml" ContentType="application/xml"/>' +
					'<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
					names
						.map(
							(_, i) =>
								`<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
						)
						.join("") +
					"</Types>",
			),
		},
		{
			name: "_rels/.rels",
			bytes: encoder.encode(
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
					'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
					'<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
					"</Relationships>",
			),
		},
		{
			name: "xl/workbook.xml",
			bytes: encoder.encode(
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
					'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
					'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
					names
						.map(
							(name, i) =>
								`<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
						)
						.join("") +
					"</sheets></workbook>",
			),
		},
		{
			name: "xl/_rels/workbook.xml.rels",
			bytes: encoder.encode(
				'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
					'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
					names
						.map(
							(_, i) =>
								`<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
						)
						.join("") +
					"</Relationships>",
			),
		},
		...sheets.map((sheet, i) => ({
			name: `xl/worksheets/sheet${i + 1}.xml`,
			bytes: encoder.encode(sheetXml(sheet.rows)),
		})),
	];
	return zipStore(files);
}
