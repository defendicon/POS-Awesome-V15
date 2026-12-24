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
	const scope = JSON.stringify([
		meta.site,
		meta.user,
		meta.profile.company,
		meta.profile.name,
		cashier,
	]);
	const rows = (await store.list()).filter((r) => r.scope === scope);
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
		await store.save(generate(), { scope, fields: clean });
		return { count: rows.length + 1 };
	}
	if (operation === "list") return { count: rows.length };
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
