import { availableReward } from "./offlineBalances.mjs";
// Keep the request identity across a crash. Resolve an uncertain POST by
// looking it up on the original opening before allowing another movement.
export async function registerCash({
	store,
	meta,
	call,
	check,
	generate,
	data,
}) {
	const inv = await store.inventory();
	const a = inv.assignment;
	check();
	if (
		!a?.dedicated ||
		a.serverClosed ||
		a.state !== "native" ||
		inv.pending ||
		inv.openCarts
	)
		throw Error("Checkout: Finish carts and sync first.");
	let operation = data?.operation;
	if (a.cashPending) operation = "check";
	else if (!["options", "post"].includes(operation))
		throw Error("Invalid movement.");
	const id =
		a.cashPending ||
		(operation === "post" ? "native-" + generate() : undefined);
	if (operation === "post") {
		await store.mark(inv.revision, { ...a, cashPending: id });
		check();
	}
	const reply = await call({
		operation,
		request_id: id,
		fields: operation === "post" ? data.fields : undefined,
	});
	check();
	if (
		reply?.opening !== meta.opening ||
		reply.currency !== meta.companyCurrency ||
		!reply.mode
	)
		throw Error("Invalid cash movement response.");
	if (operation === "options") return reply;
	if (
		reply.id !== id ||
		!Number.isFinite(reply.total) ||
		reply.total < 0 ||
		(operation === "post" && !reply.name)
	)
		throw Error("Invalid movement acknowledgement.");
	const latest = await store.inventory();
	check();
	if (
		latest.assignment?.marker !== a.marker ||
		latest.assignment.cashPending !== id
	)
		throw Error("Invalid register.");
	const next = {
		...latest.assignment,
		cashMovement: { mode: reply.mode, total: reply.total },
	};
	delete next.cashPending;
	await store.mark(latest.revision, next);
	return { resolved: true, name: reply.name, total: reply.total };
}

export async function queueCash({
	store,
	meta,
	token,
	now,
	generate,
	check,
	data,
}) {
	const { revision, assignment: a, openCarts } = await store.inventory();
	const policy = meta.bootstrap.checkout.offline_cash;
	check();
	if (
		!a?.dedicated ||
		a.serverClosed ||
		a.cashPending ||
		a.state !== "native" ||
		openCarts ||
		!policy ||
		!Object.hasOwn(meta.openingBalances || {}, policy.mode) ||
		policy.currency !== meta.companyCurrency ||
		!token
	)
		throw Error(
			"Checkout: Prepare cash movements online and finish the open cart.",
		);
	if (data.operation === "options") return { ...policy, offline: true };
	const { amount, kind, account, remarks } = data.fields || {};
	if (
		data.operation !== "post" ||
		!Number.isFinite(amount) ||
		amount <= 0 ||
		Number(amount.toFixed(meta.bootstrap.checkout.precision ?? 2)) !==
			amount ||
		(policy.limit > 0 && amount > policy.limit) ||
		typeof remarks !== "string" ||
		!remarks.trim() ||
		remarks.length > 200 ||
		!(kind === "Expense"
			? policy.expense && policy.accounts.includes(account)
			: kind === "Deposit" && policy.deposit && policy.destination)
	)
		throw Error(
			"Checkout: Check amount, account and remarks against the saved profile.",
		);
	const entry = {
		operation: "post",
		request_id: "native-" + generate(),
		captured: new Date(now()).toISOString(),
		token,
		fields: {
			kind,
			amount,
			remarks,
			account,
			mode: policy.mode,
			source: policy.source,
			destination: policy.destination,
		},
	};
	const cashQueue = [...(a.cashQueue || []), entry];
	const total = Number(
		((a.cashMovement?.total || 0) + amount).toFixed(
			meta.bootstrap.checkout.precision ?? 2,
		),
	);
	await store.mark(revision, {
		...a,
		opening: meta.opening,
		balances: meta.openingBalances,
		cashQueue,
		cashMovement: { mode: policy.mode, total },
	});
	return { resolved: true, queued: true, total };
}

export async function queueFunding({
	store,
	meta,
	access,
	now,
	generate,
	check,
	data,
	sales,
	inv,
}) {
	const { assignment: a, revision } = inv;
	const settings = meta.bootstrap.checkout,
		policy = settings.gift_funding;
	const { operation, amount } = data;
	if (
		!meta.rewardBook?.reservation ||
		!access?.supervisor ||
		!access.token ||
		!a?.dedicated ||
		a.state !== "native" ||
		a.cashPending ||
		a.serverClosed ||
		inv.openCarts ||
		!policy ||
		policy.currency !== meta.companyCurrency ||
		!Object.hasOwn(meta.openingBalances || {}, policy.mode) ||
		(a.giftTotal && a.giftMode !== policy.mode)
	)
		throw Error(
			"Checkout: Supervisor PIN and prepared cash profile required.",
		);
	if (
		!["Issue", "Top Up"].includes(operation) ||
		!Number.isFinite(amount) ||
		amount <= 0 ||
		Number(amount.toFixed(Math.min(2, settings.precision ?? 2))) !== amount
	)
		throw Error("Checkout: Enter the exact cash received.");
	const captured = new Date(now()).toISOString();
	const code =
		operation === "Issue"
			? "GC-" + generate().replaceAll("-", "").toUpperCase()
			: String(data.code || "")
					.trim()
					.toUpperCase();
	const expiry = (operation === "Issue" && data.expiry) || null;
	if (
		expiry &&
		(!/^\d{4}-\d{2}-\d{2}$/.test(expiry) ||
			new Date(expiry).toISOString().slice(0, 10) !== expiry ||
			expiry <=
				new Intl.DateTimeFormat("sv-SE", {
					timeZone: settings.timezone || "UTC",
				}).format(new Date(captured)))
	)
		throw Error("Checkout: Select a future expiry date.");
	if (operation === "Top Up")
		await availableReward({
			store,
			meta,
			sales,
			kind: "gift",
			fields: { code },
			check,
			now,
		});
	const entry = {
		operation,
		amount,
		code,
		expiry,
		policy,
		captured,
		token: access.token,
		request_id: generate(),
	};
	check();
	await store.mark(revision, {
		...a,
		opening: meta.opening,
		balances: meta.openingBalances,
		cashQueue: [...(a.cashQueue || []), entry],
		giftMode: policy.mode,
		giftTotal: Number(((a.giftTotal || 0) + amount).toFixed(2)),
		lastFunding: { operation, code, amount, expiry },
	});
	return { code, amount, operation };
}

export async function replayCash({ item, meta, call, csrf, check }) {
	let total;
	for (const entry of item.cashQueue) {
		check();
		if (entry.operation === "Issue" || entry.operation === "Top Up") {
			const result = await call(
				"fundGift",
				{ ...entry, opening: item.opening, terminal: item.terminal },
				csrf,
			);
			check();
			if (
				result?.id !== entry.request_id ||
				result.opening !== item.opening ||
				result.amount !== entry.amount ||
				result.currency !== meta.companyCurrency
			)
				throw Error("Checkout: Funding acknowledgement mismatch.");
			continue;
		}
		const reply = await call(
			"registerCash",
			{ ...entry, opening: item.opening, terminal: item.terminal },
			csrf,
		);
		check();
		if (
			reply?.id !== entry.request_id ||
			!reply.name ||
			reply.opening !== item.opening ||
			reply.currency !== meta.companyCurrency ||
			reply.mode !== entry.fields.mode ||
			!Number.isFinite(reply.total) ||
			reply.total < 0
		)
			throw Error("Checkout: Cash movement acknowledgement mismatch.");
		total = reply.total;
	}
	return total === undefined
		? item.cashMovement
		: { mode: item.cashMovement.mode, total };
}
