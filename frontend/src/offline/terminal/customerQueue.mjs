function customerScope(meta, cashier) {
	return JSON.stringify([
		meta.site,
		meta.user,
		meta.profile.company,
		meta.profile.name,
		cashier,
	]);
}
export async function pendingCustomers(store, meta, cashier) {
	const scope = customerScope(meta, cashier);
	const rows = (await store.list()).filter((r) => r.scope === scope);
	return rows;
}
// A customer request is master data. It may span device shifts but must never
// be sent by a different site, company, profile, user or cashier.
export async function customerRequest({
	store,
	meta,
	cashier,
	operation,
	fields,
	generate,
	send,
	check,
}) {
	const rows = await pendingCustomers(store, meta, cashier);
	const summary = () => ({
		count: rows.length,
		customers: rows.map((r) => ({
			id: "local-" + r.id,
			name: r.fields.customer_name,
		})),
	});
	check();
	if (operation === "queue") {
		const clean = {};
		for (const key of [
			"customer_name",
			"customer_group",
			"territory",
			"mobile_no",
			"customer_type",
		]) {
			const value = fields?.[key];
			if (
				typeof value !== "string" ||
				!value.trim() ||
				value.length > 140
			)
				throw Error("Invalid customer details.");
			clean[key] = value.trim();
		}
		const phone = (number) => number.replace(/\D/g, "");
		if (
			!phone(clean.mobile_no) ||
			rows.some(
				(r) => phone(r.fields.mobile_no) === phone(clean.mobile_no),
			)
		)
			throw Error("Invalid or already queued mobile number.");
		const id = generate();
		const scope = customerScope(meta, cashier);
		await store.save(id, { scope, fields: clean });
		rows.push({ id, fields: clean });
		return { ...summary(), selected: "local-" + id };
	}
	if (operation === "list") return summary();
	let sent = 0;
	for (const row of rows) {
		check();
		const result = await send({ ...row.fields, request_id: row.id });
		check();
		if (!result?.name || result.request_id !== row.id)
			throw Error("Invalid customer acknowledgement.");
		await store.finish(row.id);
		sent++;
	}
	return { count: 0, sent };
}
