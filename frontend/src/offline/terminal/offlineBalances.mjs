// Use the same sealed invoice journal that commits the cart and payment.
// Amounts already acknowledged before the snapshot are reflected in ERPNext.
export async function availableReward({
	meta,
	store,
	kind,
	fields,
	sales,
	online,
	check,
	now,
}) {
	const gift = kind === "gift";
	const code = gift
		? String(fields.code || "")
				.trim()
				.toUpperCase()
		: fields.customer;
	if (!code || code.length > 140 || !["loyalty", "gift"].includes(kind))
		throw Error("Invalid reward reference.");
	const p = meta.profile;
	const key = [
		meta.site,
		meta.user,
		p.company,
		p.name,
		p.warehouse,
		p.currency,
		kind,
		code,
	];
	const debits = [];
	for (const s of sales) {
		const units = gift
			? (s.data?.gift_card_redemptions || []).reduce(
					(sum, row) =>
						sum +
						(row.gift_card_code?.trim().toUpperCase() === code
							? Number(row.amount)
							: 0),
					0,
				)
			: s.invoice.customer === code
				? Number(s.invoice.loyalty_points || 0)
				: 0;
		if (units > 0)
			debits.push({
				id: s.invoice.posa_client_request_id,
				units,
				submitted: s.journal.state === "submitted",
			});
	}
	const stamp = now();
	let snapshot;
	if (online) {
		const data = await online();
		check();
		if (data.customer !== fields.customer || data.currency !== p.currency)
			throw Error("Invalid reward scope.");
		snapshot = {
			data,
			stamp,
			posted: debits.filter((d) => d.submitted).map((d) => d.id),
		};
		if (store.balances) await store.balances.save(key, snapshot);
	} else {
		snapshot = await store.balances?.load(key);
		check();
		if (!snapshot || snapshot.stamp > stamp)
			throw Error(
				"Checkout: Check this balance online before offline redemption.",
			);
		if (
			gift &&
			snapshot.data.expiry &&
			new Date(stamp).toISOString().slice(0, 10) >= snapshot.data.expiry
		)
			throw Error("Checkout: Verify card expiry online.");
	}
	const { data, posted } = snapshot;
	const prior = new Set(posted);
	const used = debits.reduce(
		(sum, d) => sum + (prior.has(d.id) ? 0 : d.units),
		0,
	);
	const field = gift ? "balance" : "points";
	const remaining = Number(data[field]) - used;
	if (!Number.isFinite(remaining)) throw Error("Invalid balance.");
	return {
		...data,
		customer: fields.customer,
		[field]: Math.max(
			0,
			Number(remaining.toFixed(meta.bootstrap.checkout.precision ?? 2)),
		),
		offline: !online,
	};
}
