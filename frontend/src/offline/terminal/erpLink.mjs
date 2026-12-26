// Portable transport contract. A host supplies an isolated authenticated ERPNext session.
function ensure(ok, msg) {
	if (!ok) throw Error("Standalone: " + msg);
}
export function recordsForERP(book, users) {
	const output = users.map(({ id, name, enabled, role }) => ({
		kind: "Staff",
		id,
		name,
		enabled,
		role,
	}));
	const invoices = new Map();
	for (const r of book.entries) {
		if (r.kind !== "Purchases") {
			output.push(r);
			continue;
		}
		const id = JSON.stringify([r.supplier.toLowerCase(), r.reference.toLowerCase()]);
		if (!invoices.has(id)) {
			const { supplier, reference, date, method, paid, outstanding, by, created } = r;
			const invoice = {
				kind: r.kind,
				supplier,
				reference,
				date,
				method,
				paid,
				outstanding,
				by,
				created,
				total: r.invoiceTotal ?? r.total,
				lines: [],
			};
			invoices.set(id, invoice);
			output.push(invoice);
		}
		const { item, unit, quantity, rate, total, received } = r;
		invoices.get(id).lines.push({ item, unit, quantity, rate, total, received });
	}
	return output;
}
export function erpLink(connect) {
	let handle, profile, token;
	async function disconnect() {
		const old = handle;
		handle = profile = token = undefined;
		if (old) await old.clear();
	}
	async function inspect(data, state, check) {
		await disconnect();
		check();
		let session;
		try {
			session = await connect(data.site);
			check();
			const result = await session.call("standaloneProfile", { profile: data.profile });
			check();
			ensure(
				result?.token &&
					result.target?.profile === data.profile &&
					Array.isArray(result.target.payments),
				"Check the POS Profile and server version.",
			);
			ensure(
				result.target.currency === state.settings.currency,
				"Company currency does not match.",
			);
			if (state.erp)
				ensure(
					state.erp.site === session.site &&
						state.erp.target.profile === data.profile &&
						state.erp.target.company === result.target.company,
					"This store is already linked elsewhere.",
				);
			handle = session;
			profile = result.target;
			token = result.token;
			return { site: handle.site, target: profile, previous: state.erp?.mapping };
		} catch (e) {
			if (session) await session.clear();
			if (e.message?.startsWith("Standalone:")) throw e;
			throw Error(
				"Standalone: Sign-in failed. Check HTTPS, server migration, System Manager access and profile name.",
			);
		}
	}
	async function push(data, state, book, version, check, persist) {
		const session = handle,
			target = profile,
			csrf = token;
		ensure(session && target, "Connect to ERPNext first.");
		const cfg = state.settings;
		const mapping = {
			local: cfg,
			cash: data.cash,
			bank: cfg.bank ? data.bank : "",
			customer: data.customer,
		};
		ensure(
			target.payments.includes(mapping.cash) &&
				(!cfg.bank ||
					(target.payments.includes(mapping.bank) && mapping.bank !== mapping.cash)) &&
				mapping.customer,
			"Check payment and customer mappings.",
		);
		const rows = recordsForERP(book, state.users);
		const counts = { created: 0, updated: 0, unchanged: 0 };
		state.erp = {
			site: session.site,
			target,
			mapping,
			complete: false,
			total: rows.length,
			accepted: 0,
		};
		await persist();
		for (let i = 0; i < rows.length; i += 100) {
			check();
			const batch = rows.slice(i, i + 100);
			let result;
			try {
				result = await session.call(
					"standaloneBatch",
					{ source: state.id, target, version, rows: batch, mapping },
					csrf,
				);
			} catch {
				throw Error(
					"Standalone: Sync stopped after " +
						i +
						" records. Check connection, mappings and server errors. Reconnect and retry this store.",
				);
			}
			check();
			ensure(
				result?.source === state.id &&
					result.version === version &&
					result.accepted === batch.length &&
					Object.keys(counts).every(
						(k) => Number.isInteger(result.counts?.[k]) && result.counts[k] >= 0,
					) &&
					Object.keys(counts).reduce((n, k) => n + result.counts[k], 0) === batch.length,
				"Unexpected acknowledgement. Retry sync.",
			);
			for (const k of Object.keys(counts)) counts[k] += result.counts[k];
			state.erp.accepted += batch.length;
		}
		state.erp = { ...state.erp, complete: true, counts, revision: book.revision, at: Date.now() };
		await persist();
		return state.erp;
	}
	return { inspect, push, disconnect };
}
