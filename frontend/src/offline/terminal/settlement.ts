import { round } from "../../lib/pricingEngine";

export type Tender = { mode: string; amount: number };
type Mapping = Record<
	string,
	{ account: string; account_type: string; account_currency: string }
>;
type Settings = {
	precision: number;
	payment_types?: Record<string, string>;
	credit?: boolean;
	partial?: boolean;
};
export function tenderOptions(
	profile: any,
	mapping: Mapping,
	settings: Settings,
	customer: string,
	doctype: string,
) {
	const types = new Map<string, string>();
	for (const { mode_of_payment: mode } of profile.payments || []) {
		const account = mapping[mode];
		if (!account?.account || account.account_currency !== profile.currency)
			continue;
		const type =
			settings.payment_types?.[mode] ??
			(!settings.payment_types && account.account_type === "Cash"
				? "Cash"
				: "");
		if (
			(type === "Cash" && account.account_type === "Cash") ||
			(["Bank", "General"].includes(type) &&
				account.account_type === "Bank")
		)
			types.set(mode, type);
	}
	const credit =
		!!settings.credit &&
		doctype === "Sales Invoice" &&
		!!customer &&
		customer !== profile.customer;
	return {
		types,
		credit,
		partial: credit && !!settings.partial,
		precision: settings.precision,
	};
}
export function paymentBalance(
	total: number,
	rows: Tender[],
	precision: number,
) {
	const paid = round(
		rows.reduce((n, r) => n + Number(r.amount), 0),
		precision,
	);
	return { paid, due: round(total - paid, precision) };
}
// Keep manually entered portions, filling the other tender from the invoice balance.
export function fillRemainder(
	total: number,
	rows: Tender[],
	index: number,
	precision: number,
) {
	const target = rows[index];
	if (!target) return;
	target.amount = Math.max(
		0,
		paymentBalance(
			total,
			rows.filter((_, i) => i !== index),
			precision,
		).due,
	);
}

export function cashSettlement(
	total: number,
	rows: Tender[],
	cashModes: string[],
	precision: number,
) {
	const { paid, due } = paymentBalance(total, rows, precision);
	const cash = rows.filter((row) => cashModes.includes(row.mode));
	const valid = rows.every(
		(row) =>
			Number.isFinite(row.amount) &&
			row.amount > 0 &&
			round(row.amount, precision) === row.amount,
	);
	// A single cash portion may include notes to return. Never refund bank overpayment.
	const change =
		valid && due < 0 && cash.length === 1 && cash[0]!.amount > -due
			? -due
			: 0;
	const applied = rows.map((row) =>
		row === cash[0] && change
			? { ...row, amount: round(row.amount - change, precision) }
			: row,
	);
	return { paid, due, change, applied, received: cash[0]?.amount };
}

export function settle(
	total: number,
	rows: Tender[],
	onCredit: boolean,
	options: ReturnType<typeof tenderOptions>,
	mapping: Mapping,
) {
	const { types, credit, partial, precision } = options;
	if (
		!Array.isArray(rows) ||
		rows.length > types.size ||
		new Set(rows.map((r) => r?.mode)).size !== rows.length ||
		rows.some(
			(r) =>
				!r ||
				!types.has(r.mode) ||
				!Number.isFinite(r.amount) ||
				r.amount <= 0 ||
				round(r.amount, precision) !== r.amount,
		)
	)
		throw Error(
			"Checkout: Check exact payment amounts and select each profile account once.",
		);
	const { paid, due } = paymentBalance(total, rows, precision);
	if (onCredit ? !credit || due <= 0 || (paid > 0 && !partial) : due !== 0)
		throw Error(
			"Checkout: Enter the exact payment or choose an authorized credit sale.",
		);
	return {
		payments: rows.map(({ mode, amount }) => ({
			mode_of_payment: mode,
			amount,
			account: mapping[mode]!.account,
			type: types.get(mode),
		})),
		paid_amount: paid,
		outstanding_amount: due,
	};
}
