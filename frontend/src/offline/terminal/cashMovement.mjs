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
