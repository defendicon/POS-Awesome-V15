import { journalEntries } from "./accounting.mjs";

// Bank reconciliation over the derived journal.
//
// Statement lines are BankStatement records (see records.mjs): `amount`
// is signed from the bank's point of view — positive is money in (a
// credit on the statement), negative is money out. A book movement is a
// journal line on a Cash & Bank account: debit = money in, credit =
// money out, so its signed amount is debit - credit and matches the
// statement sign directly. Matching is stored on the statement line
// (status + matchedRef); the book itself is never edited.
//
// Money is compared in BigInt minor units at the book precision, like
// accounting.mjs / reports.mjs.

function minor(value, precision) {
	const n = Number(value ?? 0);
	return Number.isFinite(n) ? BigInt(Math.round(n * 10 ** precision)) : 0n;
}
function money(value, precision) {
	if (
		value > BigInt(Number.MAX_SAFE_INTEGER) ||
		value < BigInt(Number.MIN_SAFE_INTEGER)
	)
		throw Error(
			"Standalone: Report exceeds safe precision. Narrow the date range.",
		);
	return Number(value) / 10 ** precision;
}
const dayMs = 86400000;
function dayDiff(a, b) {
	const ta = Date.parse(a + "T00:00:00Z");
	const tb = Date.parse(b + "T00:00:00Z");
	if (!Number.isFinite(ta) || !Number.isFinite(tb)) return Infinity;
	return Math.abs(Math.round((ta - tb) / dayMs));
}

// Stable identity for one journal movement. Journal lines are derived,
// so the identity is built from the posting itself: account, date,
// source kind/reference and signed amount, plus an occurrence counter
// for identical postings (e.g. two equal cash sales the same day).
// Appending new entries never renumbers earlier occurrences because the
// journal replays in book order.
export function bookMovements(entries, precision, options = {}, account = "") {
	const seen = new Map();
	const movements = [];
	for (const line of journalEntries(entries, precision, options)) {
		if (account && line.account !== account) continue;
		const signed = minor(line.debit, precision) - minor(line.credit, precision);
		if (!signed) continue;
		const base = [
			line.account,
			line.date,
			line.kind,
			line.reference,
			signed.toString(),
		].join("|");
		const occurrence = seen.get(base) || 0;
		seen.set(base, occurrence + 1);
		movements.push({
			id: base + "|" + occurrence,
			account: line.account,
			date: line.date,
			kind: line.kind,
			reference: line.reference,
			narration: line.narration,
			amount: money(signed, precision),
		});
	}
	return movements;
}

export function statementLines(entries, account = "") {
	return entries
		.filter(
			(r) =>
				r.kind === "BankStatement" && (!account || r.account === account),
		)
		.map((r) => ({ ...r, amount: Number(r.amount) }))
		.sort(
			(a, b) =>
				a.date.localeCompare(b.date) ||
				a.reference.localeCompare(b.reference),
		);
}

// Auto-match suggestions: for every unmatched statement line, the book
// movements with the exact same signed amount within `windowDays`,
// closest date first. A movement already matched to another line (or
// suggested for an earlier line in this pass) is not suggested again,
// so one click on "Auto-match" can apply every suggestion safely.
export function matchSuggestions(
	entries,
	precision,
	options = {},
	account = "",
	windowDays = 5,
) {
	const lines = statementLines(entries, account).filter(
		(r) => r.status === "Unmatched",
	);
	const movements = bookMovements(entries, precision, options, account);
	const taken = new Set(
		statementLines(entries, account)
			.filter((r) => r.status === "Matched" && r.matchedRef)
			.map((r) => r.matchedRef),
	);
	const suggestions = [];
	for (const line of lines) {
		const amount = minor(line.amount, precision);
		const candidates = movements
			.filter(
				(m) =>
					!taken.has(m.id) &&
					minor(m.amount, precision) === amount &&
					dayDiff(m.date, line.date) <= windowDays,
			)
			.sort(
				(a, b) =>
					dayDiff(a.date, line.date) - dayDiff(b.date, line.date) ||
					a.date.localeCompare(b.date) ||
					a.id.localeCompare(b.id),
			);
		if (candidates.length) {
			taken.add(candidates[0].id);
			suggestions.push({
				reference: line.reference,
				movement: candidates[0],
				alternatives: candidates.length - 1,
			});
		}
	}
	return suggestions;
}

// Reconciliation summary for one account. Book balance is every journal
// movement on the account; statement balance is every imported line
// (ignored lines excluded); reconciled balance is the matched lines.
// Difference = statement - book: zero when every statement line is
// matched and nothing in the book is missing from the statement.
export function reconciliation(entries, precision, options = {}, account = "") {
	const lines = statementLines(entries, account);
	const movements = bookMovements(entries, precision, options, account);
	const matchedRefs = new Set(
		lines
			.filter((r) => r.status === "Matched" && r.matchedRef)
			.map((r) => r.matchedRef),
	);
	const sum = (rows, pick) =>
		rows.reduce((total, row) => total + minor(pick(row), precision), 0n);
	const book = sum(movements, (m) => m.amount);
	const statement = sum(
		lines.filter((r) => r.status !== "Ignored"),
		(r) => r.amount,
	);
	const reconciled = sum(
		lines.filter((r) => r.status === "Matched"),
		(r) => r.amount,
	);
	const unmatchedBook = movements.filter((m) => !matchedRefs.has(m.id));
	return {
		account,
		bookBalance: money(book, precision),
		statementBalance: money(statement, precision),
		reconciledBalance: money(reconciled, precision),
		difference: money(statement - book, precision),
		unmatchedStatement: lines.filter((r) => r.status === "Unmatched"),
		unmatchedBook,
		matchedCount: lines.filter((r) => r.status === "Matched").length,
		ignoredCount: lines.filter((r) => r.status === "Ignored").length,
		lines,
		movements,
	};
}

// --- Statement CSV parsing -------------------------------------------
// Tolerant of real bank exports: header row optional, columns found by
// name (date / description|narration|details / amount, or separate
// debit+credit / withdrawal+deposit columns, optional reference /
// cheque columns), dates as YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY or
// "05 Jan 2026", amounts with commas, brackets for negatives, DR/CR
// suffixes and currency symbols. Rows that cannot be read are reported
// in `errors` instead of failing the whole import.

const months = {
	jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
	jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};
export function parseStatementDate(text) {
	const value = String(text ?? "").trim();
	let m = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
	if (m) return iso(m[1], m[2], m[3]);
	m = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
	if (m) return iso(m[3], m[2], m[1]); // day-first, as PK/UK banks print
	m = value.match(/^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{4})/);
	if (m && months[m[2].toLowerCase()])
		return iso(m[3], months[m[2].toLowerCase()], m[1]);
	m = value.match(/^([A-Za-z]{3})[a-z]* (\d{1,2}),? (\d{4})/);
	if (m && months[m[1].toLowerCase()])
		return iso(m[3], months[m[1].toLowerCase()], m[2]);
	return "";
}
function iso(year, month, day) {
	const value =
		year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
	return Number.isFinite(Date.parse(value)) &&
		new Date(value).toISOString().startsWith(value)
		? value
		: "";
}

// Returns a signed decimal string, or "" when unreadable. `forceSign`
// is -1 for a debit/withdrawal column, +1 for credit/deposit.
export function parseStatementAmount(text, forceSign = 0) {
	let value = String(text ?? "").trim();
	if (!value || value === "-" || value === "—") return "";
	let sign = 1;
	if (/^\(.*\)$/.test(value)) {
		sign = -1;
		value = value.slice(1, -1);
	}
	const suffix = value.match(/\b(DR|CR)\b\.?$/i);
	if (suffix) {
		sign = suffix[1].toUpperCase() === "DR" ? -1 : 1;
		value = value.slice(0, suffix.index);
	}
	value = value.replace(/[^0-9.+-]/g, "").replace(/,/g, "");
	if (!/^[+-]?\d+(\.\d+)?$/.test(value)) return "";
	let amount = Number(value) * sign;
	if (forceSign) amount = Math.abs(amount) * forceSign;
	if (!amount) return "";
	return String(Math.round(amount * 10000) / 10000);
}

function splitCsvLine(line, delimiter) {
	const cells = [];
	let cell = "",
		quoted = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (quoted) {
			if (ch === '"' && line[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (ch === '"') quoted = false;
			else cell += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === delimiter) {
			cells.push(cell.trim());
			cell = "";
		} else cell += ch;
	}
	cells.push(cell.trim());
	return cells;
}

export function parseStatementCsv(text) {
	const raw = String(text ?? "").replace(/^\uFEFF/, "");
	const lines = raw.split(/\r?\n/).filter((line) => line.trim());
	if (!lines.length) return { rows: [], errors: ["Paste or choose a statement CSV first."] };
	const delimiter = ["\t", ";", ","].sort(
		(a, b) => lines[0].split(b).length - lines[0].split(a).length,
	)[0];
	const table = lines.map((line) => splitCsvLine(line, delimiter));
	const header = table[0].map((cell) => cell.toLowerCase().replace(/[^a-z]/g, ""));
	const find = (...names) => header.findIndex((cell) => names.includes(cell));
	const hasHeader =
		find("date", "valuedate", "transactiondate", "postingdate") >= 0 ||
		find("amount", "debit", "credit", "withdrawal", "deposit") >= 0;
	const col = hasHeader
		? {
				date: find("date", "valuedate", "transactiondate", "postingdate"),
				description: find(
					"description", "narration", "details", "particulars",
					"transaction", "remarks", "memo",
				),
				amount: find("amount", "value", "transactionamount"),
				debit: find("debit", "withdrawal", "withdrawals", "paidout", "dramount"),
				credit: find("credit", "deposit", "deposits", "paidin", "cramount"),
				reference: find(
					"reference", "ref", "chequeno", "chequenumber", "checkno",
					"instrumentno", "transactionid", "refno",
				),
			}
		: { date: 0, description: 1, amount: 2, debit: -1, credit: -1, reference: 3 };
	if (col.date < 0 || (col.amount < 0 && col.debit < 0 && col.credit < 0))
		return {
			rows: [],
			errors: [
				"Could not find date and amount columns. Expected a header like date,description,amount (or debit/credit columns).",
			],
		};
	const rows = [],
		errors = [];
	for (const [index, cells] of table.entries()) {
		if (hasHeader && index === 0) continue;
		const date = parseStatementDate(cells[col.date]);
		let amount = "";
		if (col.amount >= 0) amount = parseStatementAmount(cells[col.amount]);
		if (!amount && col.debit >= 0)
			amount = parseStatementAmount(cells[col.debit], -1);
		if (!amount && col.credit >= 0)
			amount = parseStatementAmount(cells[col.credit], 1);
		if (!date || !amount) {
			// Skip trailing balance/footer lines quietly only when they
			// carry neither a date nor an amount.
			if (date || amount || cells.some((cell) => parseStatementAmount(cell)))
				errors.push(
					"Line " + (index + 1) + ": could not read date/amount — skipped.",
				);
			continue;
		}
		rows.push({
			date,
			description: (col.description >= 0 ? cells[col.description] || "" : "").slice(0, 120),
			amount,
			bankReference: (col.reference >= 0 ? cells[col.reference] || "" : "").slice(0, 120),
		});
	}
	if (!rows.length && !errors.length)
		errors.push("No statement lines found in that CSV.");
	return { rows, errors };
}

// Deterministic reference for an imported line, so importing the same
// statement twice is detected (the UI skips references already in the
// book) instead of duplicating lines. `occurrence` separates genuinely
// identical lines within one statement.
export function statementReference(account, row, occurrence = 0) {
	const text = [account, row.date, row.description, row.amount, row.bankReference]
		.join("|")
		.toLowerCase();
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return (
		"BS-" + row.date.replaceAll("-", "") + "-" +
		hash.toString(36).toUpperCase() + "-" + (occurrence + 1)
	);
}
