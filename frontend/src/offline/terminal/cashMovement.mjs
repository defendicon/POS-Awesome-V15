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

export async function replayCash({ item, meta, call, csrf, check }) {
	let total;
	for (const entry of item.cashQueue) {
		check();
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
	return { mode: item.cashMovement.mode, total };
}
