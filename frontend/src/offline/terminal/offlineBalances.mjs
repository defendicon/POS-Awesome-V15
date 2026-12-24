export async function prepareRewards(meta, call, csrf, saved, salt, terminal) {
	const stamp = Date.now();
	if (
		saved?.reservation === 1 &&
		saved.marker === meta.register &&
		stamp >= saved.stamp &&
		stamp - saved.stamp < 600000
	)
		return saved;
	const book = {
		reservation: 1,
		marker: meta.register,
		stamp,
		salt,
		gift: Object.create(null),
		loyalty: Object.create(null),
		posted: [],
	};
	for (const kind of ["gift", "loyalty"]) {
		let offset = 0;
		do {
			const page = await call(
				"rewardSnapshot",
				{ opening: meta.opening, kind, salt, offset, terminal },
				csrf,
			);
			if (
				page?.reservation !== 1 ||
				page.marker !== meta.register ||
				page.opening !== meta.opening ||
				page.currency !== meta.profile.currency ||
				!Array.isArray(page.rows) ||
				!(
					page.next === null ||
					(Number.isSafeInteger(page.next) && page.next > offset)
				)
			)
				throw Error("Invalid register rewards page.");
			for (const { key, ...row } of page.rows) {
				if (!key || Object.hasOwn(book[kind], key))
					throw Error("Rewards changed. Retry preparation.");
				book[kind][key] = { ...row, currency: page.currency };
			}
			offset = page.next;
		} while (offset !== null);
	}
	return book;
}

export async function cardKey(salt, code) {
	const hash = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(salt + code.trim().toUpperCase()),
	);
	return Array.from(new Uint8Array(hash), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}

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
	const book = meta.rewardBook;
	const inv = await store.inventory?.();
	check();
	const a = inv?.assignment;
	if (
		!online &&
		(!book?.marker ||
			book.reservation !== 1 ||
			(a &&
				(a.state !== "native" ||
					a.serverClosed ||
					(book.marker !== a.marker &&
						book.marker !== a.rewardOrigin))))
	)
		throw Error(
			"Checkout: Prepare offline reservations online on this register.",
		);
	const key = [
		meta.register,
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
	let credits = [];
	if (gift && store.inventory) {
		check();
		const pending = [...(a?.queue || []), a]
			.flatMap((item) => item?.cashQueue || [])
			.filter((r) => r.code === code);
		if (pending.length) {
			if (
				book?.reservation !== 1 ||
				(book.marker !== a?.marker && book.marker !== a?.rewardOrigin)
			)
				throw Error(
					"Checkout: Refresh reward reservations on this register.",
				);
			online = null;
		}
		credits = [
			...(a?.giftHistory || []).filter((r) => r.code === code),
			...pending,
		];
	}
	let snapshot;
	if (online) {
		const data = await online();
		check();
		if (
			data.reservation !== 1 ||
			!meta.register ||
			data.marker !== meta.register ||
			data.customer !== fields.customer ||
			data.currency !== p.currency
		)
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
		if (
			snapshot?.data?.reservation !== 1 ||
			snapshot?.data?.marker !== meta.register
		)
			snapshot = null;
		if (book && (!snapshot || book.stamp >= snapshot.stamp)) {
			const ref = gift ? await cardKey(book.salt, code) : code;
			const data = Object.hasOwn(book[kind] || {}, ref)
				? book[kind][ref]
				: null;
			snapshot = data
				? { data, stamp: book.stamp, posted: book.posted }
				: null;
		}
		const cutoff = snapshot?.stamp ?? book?.stamp ?? 0;
		credits = credits.filter((r) => !r.confirmed || r.confirmed > cutoff);
		const issue = credits.find((row) => row.operation === "Issue");
		if (!snapshot && issue)
			snapshot = {
				data: {
					currency: p.currency,
					balance: 0,
					expiry: issue.expiry,
				},
				stamp,
				posted: [],
			};
		if (!snapshot || snapshot.stamp > stamp)
			throw Error(
				"Checkout: Balance missing or reserved elsewhere. Finish the owning register online and refresh.",
			);
		if (
			gift &&
			snapshot.data.expiry &&
			new Intl.DateTimeFormat("sv-SE", {
				timeZone: meta.bootstrap.checkout.timezone || "UTC",
			}).format(new Date(stamp)) >= snapshot.data.expiry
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
	const funded = online ? 0 : credits.reduce((sum, r) => sum + r.amount, 0);
	const remaining = Number(data[field]) + funded - used;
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
