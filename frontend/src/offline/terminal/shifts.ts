import { round } from "../../lib/pricingEngine";
import { generateClientRequestId } from "../idempotency";
import { tenderSummary } from "./totals";

type Row = Record<string, any>;
export function shiftView(
	book: Row,
	sales: Row[],
	settings: Row,
	profile: Row,
) {
	const active = book.active;
	const rows = sales.filter((s) => s.own && active && s.shift === active.id);
	const totals = tenderSummary(rows, settings.precision);
	const modes: string[] =
		active?.modes ??
		Array.from(
			new Set<string>(
				(profile.payments || [])
					.map((p: Row) => p.mode_of_payment)
					.filter((m: string) => settings.payment_types?.[m]),
			),
		);
	const reportModes = Array.from(new Set([...modes, ...totals.map(row=>row.mode)]));
 const balances = reportModes.map((mode, i) => {
		const total = totals.find((r) => r.mode === mode);
		const opening = active?.counts[i] ?? 0;
		return {
			mode,
			opening,
			expected: round(
				opening + (total?.submitted ?? 0) + (total?.pending ?? 0),
				settings.precision,
			),
		};
	});
	return {
		id: active?.id,
		opened: active?.opened,
		balances,
		count: rows.length,
		pending: book.pending.length,
		closed: !active && !!book.last,
		last: book.last,
	};
}

export function recordShift(
	book: Row,
	view: Row,
	command: Row,
	access: Row,
	now: number,
	precision: number,
) {
	const counts = command.counts;
	if (
		!Array.isArray(counts) ||
		!counts.length ||
		counts.length !== view.balances.length ||
		counts.some(
			(n) => !Number.isFinite(n) || n < 0 || n !== round(n, precision),
		)
	)
		throw Error("Checkout: Enter a valid count for every payment method.");
	const stamp = new Date(now).toISOString();
	if (command.op === "openShift" && !book.active) {
		book.active = {
			id: generateClientRequestId("shift"),
			opened: stamp,
			token: access.token,
			counts,
			modes: view.balances.map((r: Row) => r.mode),
		};
	} else if (
		command.op === "closeShift" &&
		view.id &&
		command.id === view.id &&
		stamp >= book.active.opened
	) {
		const balances = view.balances.map((r: Row, i: number) => ({
			...r,
			counted: counts[i],
			difference: round(counts[i] - r.expected, precision),
		}));
		book.last = {
			id: view.id,
			opened: view.opened,
			closed: stamp,
			balances,
			count: view.count,
		};
		book.pending.push({
			...book.last,
			openToken: book.active.token,
			closeToken: access.token,
		});
		delete book.active;
	} else throw Error("Checkout: Reload the current shift.");
	return book;
}

export async function uploadShift({ read, meta, call, check }: Row) {
	const register = await read();
	const book = register.cart?.shifts;
	const report = book?.pending?.[0];
	if (!report) return;
	const entries = register.sales.filter(
		(s: Row) => s.own && s.shift === report.id,
	);
	if (
		entries.length !== report.count ||
		entries.some(
			(s: Row) => s.journal.state !== "submitted" || !s.journal.erp,
		)
	)
		return;
	const owner = await call("handover");
	check();
	if (
		owner.user !== meta.user ||
		owner.opening !== meta.opening ||
		owner.profile !== meta.profile.name ||
		owner.state !== "Native" ||
		!owner.csrf_token
	)
		throw Error("Invalid ERPNext session");
	const response = await call(
		"shiftReport",
		{
			opening: meta.opening,
			report: {
				...report,
				documents: entries.map((s: Row) => [
					s.invoice.doctype,
					s.journal.erp,
				]),
			},
		},
		owner.csrf_token,
	);
	check();
	if (response?.id !== report.id || response.opening !== meta.opening)
		throw Error("Shift acknowledgement missing");
	book.pending.shift();
	await register.change(register.cart, undefined, undefined, check);
}
