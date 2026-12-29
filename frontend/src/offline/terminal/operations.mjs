// Phase 4C operations core: gift cards, installment (qist) plans,
// layaway deposits and delivery orders. Pure derivations over the
// append-only entry book, like accounting.mjs / inventoryCore.mjs:
// balances and statuses are computed, never stored, so older backups
// gain these views automatically and a status can never drift from
// the money. All money is BigInt minor units at the book precision;
// record fields stay strings, dates stay YYYY-MM-DD.

const key = (value) => String(value ?? "").toLowerCase();

// Exact minor units for a string/number amount at `precision`.
// Invalid or blank amounts read as zero (derivations must not throw
// on a historical row); writers validate before saving.
export function minorOf(value, precision) {
	const text = String(value ?? "").trim();
	if (!/^-?\d+(\.\d+)?$/.test(text)) return 0n;
	const negative = text.startsWith("-");
	const [whole, fraction = ""] = text.replace("-", "").split(".");
	const digits = (fraction + "0".repeat(precision)).slice(0, precision);
	// Round half up when the value carries more decimals than the book.
	const roundUp =
		fraction.length > precision && fraction[precision] >= "5" ? 1n : 0n;
	const amount =
		BigInt(whole) * 10n ** BigInt(precision) +
		BigInt(digits || "0") +
		roundUp;
	return negative ? -amount : amount;
}
export const moneyOf = (minor, precision) => Number(minor) / 10 ** precision;
export function formatMinor(minor, precision) {
	const sign = minor < 0n ? "-" : "";
	const abs = minor < 0n ? -minor : minor;
	const scale = 10n ** BigInt(precision);
	const whole = abs / scale;
	if (!precision) return sign + whole.toString();
	return (
		sign +
		whole.toString() +
		"." +
		(abs % scale).toString().padStart(precision, "0")
	);
}

export const isDate = (value) =>
	/^\d{4}-\d\d-\d\d$/.test(String(value ?? "")) &&
	new Date(value).toISOString().startsWith(value);

// Add calendar months keeping the day of month, clamped to the
// target month's last day (31 Jan + 1 month = 28/29 Feb).
export function addMonths(date, months) {
	const [year, month, day] = date.split("-").map(Number);
	const target = new Date(Date.UTC(year, month - 1 + months, 1));
	const lastDay = new Date(
		Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
	).getUTCDate();
	target.setUTCDate(Math.min(day, lastDay));
	return target.toISOString().slice(0, 10);
}
export function addDays(date, days) {
	const [year, month, day] = date.split("-").map(Number);
	return new Date(Date.UTC(year, month - 1, day + days))
		.toISOString()
		.slice(0, 10);
}

// ---- Gift cards -----------------------------------------------------
// A GiftCards row issues stored value (Dr Cash/Bank, Cr Gift Card
// Liability in accounting.mjs). Redemption is a payment component on
// the Sale entry (`giftCard` code + `gift` amount); a Return carries
// its share of `gift` back, so the balance is fully derived:
// issued - redeemed on sales + restored on returns.
export function giftCards(entries, precision, today = "") {
	const cards = new Map();
	for (const r of entries)
		if (r.kind === "GiftCards")
			cards.set(key(r.code), {
				...r,
				issuedMinor: minorOf(r.amount, precision),
				redeemedMinor: 0n,
			});
	for (const r of entries) {
		if (!r.giftCard || !r.gift) continue;
		const card = cards.get(key(r.giftCard));
		if (!card) continue;
		if (r.kind === "Sale") card.redeemedMinor += minorOf(r.gift, precision);
		else if (r.kind === "Return")
			card.redeemedMinor -= minorOf(r.gift, precision);
	}
	return [...cards.values()].map((card) => {
		const balanceMinor = card.issuedMinor - card.redeemedMinor;
		const status =
			card.status === "Blocked"
				? "Blocked"
				: balanceMinor <= 0n
					? "Exhausted"
					: card.expiry && today && card.expiry < today
						? "Expired"
						: "Active";
		const { issuedMinor, redeemedMinor, ...row } = card;
		return {
			...row,
			issued: moneyOf(issuedMinor, precision),
			redeemed: moneyOf(redeemedMinor, precision),
			balance: moneyOf(balanceMinor, precision),
			balanceMinor,
			status,
		};
	});
}
export function giftCardBalance(entries, code, precision, today = "") {
	return (
		giftCards(entries, precision, today).find(
			(card) => key(card.code) === key(code),
		) || null
	);
}

// ---- Installments (qist) --------------------------------------------
// An Installments row is a payment plan over the udhaar balance of
// one credit sale. The schedule is generated once at creation and
// stored as JSON in `data` ([{due, amount}] string amounts) so a
// later frequency rule change can never rewrite an agreed plan.
// Khata Payments rows carrying `plan` = the plan reference allocate
// FIFO across the schedule; the receivable itself already exists
// from the credit sale, so a plan posts no journal of its own.
export function installmentSchedule(
	totalMinor,
	count,
	frequency,
	firstDue,
	precision,
) {
	const base = totalMinor / BigInt(count);
	const rows = [];
	let allocated = 0n;
	for (let i = 0; i < count; i++) {
		// Last installment absorbs the rounding remainder so the
		// schedule always sums exactly to the plan total.
		const amount = i === count - 1 ? totalMinor - allocated : base;
		allocated += amount;
		rows.push({
			due:
				frequency === "Weekly"
					? addDays(firstDue, i * 7)
					: addMonths(firstDue, i),
			amount: formatMinor(amount, precision),
		});
	}
	return rows;
}
export function installments(entries, precision, today = "") {
	const paidByPlan = new Map();
	for (const r of entries)
		if (r.kind === "Payments" && r.plan)
			paidByPlan.set(
				key(r.plan),
				(paidByPlan.get(key(r.plan)) || 0n) +
					minorOf(r.amount, precision),
			);
	return entries
		.filter((r) => r.kind === "Installments")
		.map((r) => {
			let schedule = [];
			try {
				schedule = JSON.parse(r.data || "[]");
			} catch {
				schedule = [];
			}
			if (!Array.isArray(schedule)) schedule = [];
			let paidLeft = paidByPlan.get(key(r.reference)) || 0n;
			const totalMinor = minorOf(r.total, precision);
			const paidMinor = paidByPlan.get(key(r.reference)) || 0n;
			let overdueMinor = 0n,
				overdueCount = 0,
				nextDue = "";
			const rows = schedule.map((row) => {
				const amountMinor = minorOf(row.amount, precision);
				const covered =
					paidLeft >= amountMinor ? amountMinor : paidLeft;
				paidLeft -= covered;
				const remainingMinor = amountMinor - covered;
				const overdue =
					remainingMinor > 0n &&
					today &&
					row.due < today &&
					r.status !== "Cancelled";
				if (overdue) {
					overdueMinor += remainingMinor;
					overdueCount++;
				}
				if (remainingMinor > 0n && !nextDue) nextDue = row.due;
				return {
					due: row.due,
					amount: moneyOf(amountMinor, precision),
					paid: moneyOf(covered, precision),
					remaining: moneyOf(remainingMinor, precision),
					overdue,
				};
			});
			const remainingMinor =
				totalMinor - paidMinor > 0n ? totalMinor - paidMinor : 0n;
			return {
				...r,
				schedule: rows,
				paid: moneyOf(paidMinor, precision),
				remaining: moneyOf(remainingMinor, precision),
				overdueAmount: moneyOf(overdueMinor, precision),
				overdueCount,
				nextDue,
				status:
					r.status === "Cancelled"
						? "Cancelled"
						: remainingMinor <= 0n
							? "Completed"
							: overdueCount
								? "Overdue"
								: "Active",
			};
		});
}
export function overdueInstallments(entries, precision, today) {
	return installments(entries, precision, today).filter(
		(plan) => plan.overdueCount > 0,
	);
}

// ---- Layaway ---------------------------------------------------------
// A Layaway row holds cart lines (`data` JSON like Quotes) against a
// deposit. The deposit is a liability (Dr Cash/Bank, Cr Layaway
// Deposits); completing creates a normal sale whose `layawayAmount`
// payment component spends the deposit (Dr Layaway Deposits), and
// cancelling refunds it in cash or converts it to khata credit.
// Stock is NOT deducted until completion; the held lines are the
// reservation note shown in Operations.
export function layaways(entries, precision) {
	const applied = new Map();
	for (const r of entries)
		if (r.kind === "Sale" && r.layawayRef)
			applied.set(
				key(r.layawayRef),
				(applied.get(key(r.layawayRef)) || 0n) +
					minorOf(r.layawayAmount, precision),
			);
	for (const r of entries)
		if (r.kind === "Return" && r.layawayRef)
			applied.set(
				key(r.layawayRef),
				(applied.get(key(r.layawayRef)) || 0n) -
					minorOf(r.layawayAmount, precision),
			);
	return entries
		.filter((r) => r.kind === "Layaway")
		.map((r) => {
			const depositMinor = minorOf(r.deposit, precision);
			const appliedMinor = applied.get(key(r.reference)) || 0n;
			let lines = [];
			try {
				lines = JSON.parse(r.data || "{}").lines || [];
			} catch {
				lines = [];
			}
			return {
				...r,
				lines,
				applied: moneyOf(appliedMinor, precision),
				depositBalance: moneyOf(depositMinor - appliedMinor, precision),
			};
		});
}

// ---- Delivery --------------------------------------------------------
// A Delivery row is a home-delivery order linked to a sale. Charges
// collected with the order post Dr Cash/Bank, Cr Delivery Income at
// creation (accounting.mjs); cancelling reverses that posting.
export const deliveryStatuses = [
	"Pending",
	"Dispatched",
	"Delivered",
	"Cancelled",
];
export function deliveries(entries) {
	return entries.filter((r) => r.kind === "Delivery");
}
export function pendingDeliveries(entries) {
	return deliveries(entries).filter((r) =>
		["Pending", "Dispatched"].includes(r.status),
	);
}
