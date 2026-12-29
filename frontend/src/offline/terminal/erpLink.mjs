import { mergeRemote } from "./erpDelta.mjs";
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
		if (r.kind === "Adjustments" && r.origin === "ERPNext") continue;
		// Local accounting registers the ERPNext inbox does not understand
		// yet (khata payments, chart additions, manual journals). Sending
		// them would fail the whole batch as an unsupported record.
		if (
			[
				"Payments",
				"Accounts",
				"Journals",
				"Quotes",
				"Orders",
				"PurchaseReturns",
				"Cheques",
				"Promotions",
				"BankStatement",
				"Warehouses",
				"Branches",
				"Transfers",
				"BOMs",
				"Production",
				"GiftCards",
				"Installments",
				"Layaway",
				"Delivery",
				"DigitalInvoices",
				"Employees",
				"Attendance",
				"Payroll",
				"Assets",
				"Depreciation",
				"AssetDisposals",
				"Budgets",
				"JobCards",
				"Campaigns",
				"RentalItems",
				"Rentals",
				"Recurring",
			].includes(r.kind)
		)
			continue;
		if (r.kind === "Sale" && (r.serviceRef || r.recurringRef)) continue;
		if (r.kind !== "Purchases") {
			output.push(r);
			continue;
		}
		const id = JSON.stringify([
			r.supplier.toLowerCase(),
			r.reference.toLowerCase(),
		]);
		if (!invoices.has(id)) {
			const {
				supplier,
				reference,
				date,
				method,
				paid,
				outstanding,
				by,
				created,
			} = r;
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
		invoices
			.get(id)
			.lines.push({ item, unit, quantity, rate, total, received });
	}
	return output;
}
export function erpLink(connect) {
	let handle, profile, token, stockAudit;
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
			const result = await session.call("standaloneProfile", {
				profile: data.profile,
			});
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
			stockAudit = result.stock_audit === true;
			return {
				site: handle.site,
				target: profile,
				previous: state.erp?.mapping,
			};
		} catch (e) {
			if (session) await session.clear();
			if (e.message?.startsWith("Standalone:")) throw e;
			throw Error(
				"Standalone: Sign-in failed. Check HTTPS, server migration, System Manager access and profile name.",
			);
		}
	}
	async function push(
		data,
		state,
		book,
		version,
		check,
		persist,
		writeBook,
		silent = false,
	) {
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
					(target.payments.includes(mapping.bank) &&
						mapping.bank !== mapping.cash)) &&
				mapping.customer,
			"Check payment and customer mappings.",
		);
		const previous = state.erp;
		const staff = JSON.stringify(
			recordsForERP({ entries: [] }, state.users),
		);
		const idle =
			silent &&
			previous?.complete &&
			Array.isArray(previous.uploaded) &&
			Number.isSafeInteger(book.revision) &&
			previous.uploadRevision === book.revision &&
			previous.staff === staff &&
			previous.automatic === (data.automatic === true);
		const all = idle ? [] : recordsForERP(book, state.users);
		const keys = idle ? previous.uploaded : [];
		const encoder = new TextEncoder();
		for (let i = 0; i < all.length; i += 128) {
			check();
			const hashes = await Promise.all(
				all.slice(i, i + 128).map(async (row) => {
					const bytes = await globalThis.crypto.subtle.digest(
						"SHA-256",
						encoder.encode(JSON.stringify(row)),
					);
					return Array.from(new Uint8Array(bytes), (x) =>
						x.toString(16).padStart(2, "0"),
					).join("");
				}),
			);
			keys.push(...hashes);
		}
		check();
		const known = idle ? null : new Set(previous?.uploaded || []);
		const rows = idle ? [] : all.filter((r, i) => !known.has(keys[i]));
		const posted = { ...previous?.posted };
		const automatic = data.automatic === true;
		if (previous?.posted && Object.keys(posted).length)
			ensure(
				JSON.stringify(previous.mapping) === JSON.stringify(mapping) &&
					JSON.stringify(previous.target) === JSON.stringify(target),
				"Posting mapping changed. Review the register.",
			);
		const counts = { created: 0, updated: 0, unchanged: 0 };
		state.erp = {
			site: session.site,
			target,
			mapping,
			complete: false,
			total: rows.length,
			automatic,
			pull: data.pull === true,
			posted,
			uploaded: previous?.uploaded || [],
			cursors: { ...previous?.cursors },
			accepted: 0,
		};
		await persist();
		const heartbeat = silent && !rows.length && previous?.complete;
		for (
			let i = 0;
			i < (heartbeat ? 0 : Math.max(1, rows.length));
			i += 100
		) {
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
						(k) =>
							Number.isInteger(result.counts?.[k]) &&
							result.counts[k] >= 0,
					) &&
					Object.keys(counts).reduce(
						(n, k) => n + result.counts[k],
						0,
					) === batch.length,
				"Unexpected acknowledgement. Retry sync.",
			);
			for (const k of Object.keys(counts)) counts[k] += result.counts[k];
			state.erp.accepted += batch.length;
		}
		state.erp.uploaded = keys;
		state.erp.staff = staff;
		state.erp.uploadRevision = book.revision;
		if (automatic) {
			await persist();
			for (const [i, record] of all.entries()) {
				if (
					![
						"Sale",
						"Return",
						"Purchases",
						"Opening",
						"Adjustments",
						"Expenses",
					].includes(record.kind) ||
					posted[keys[i]]
				)
					continue;
				check();
				let result;
				try {
					result = await session.call(
						"standalonePost",
						{ source: state.id, target, record },
						csrf,
					);
				} catch {
					state.erp.error = record.kind + " " + record.reference;
					await persist();
					throw Error(
						"Standalone: Posting paused at " +
							state.erp.error +
							". Check ERPNext mappings, ledger and permissions. Retry after correction.",
					);
				}
				check();
				ensure(
					result?.source === state.id &&
						result.reference === record.reference &&
						result.document,
					"Invalid posting response.",
				);
				posted[keys[i]] = result.document;
			}
		}
		if (data.pull === true) {
			const mode = automatic ? "withStock" : "masters";
			let cursor = state.erp.cursors[mode] || {};
			const changes = [];
			while (true) {
				check();
				let page;
				try {
					page = await session.call(
						"standaloneChanges",
						{ source: state.id, target, stock: automatic, cursor },
						csrf,
					);
				} catch {
					throw Error(
						"Standalone: Download failed. Check server version and reconnect.",
					);
				}
				check();
				ensure(
					page?.source === state.id &&
						Array.isArray(page.rows) &&
						page.rows.length <= 100 &&
						page.cursor &&
						typeof page.more === "boolean",
					"Invalid sync page.",
				);
				ensure(
					!page.more ||
						(page.rows.length &&
							JSON.stringify(cursor) !==
								JSON.stringify(page.cursor)),
					"Sync cursor stalled.",
				);
				changes.push(...page.rows);
				cursor = page.cursor;
				if (!page.more) break;
			}
			const result = changes.length
				? mergeRemote(book, cfg, changes, automatic)
				: { changed: 0 };
			if (result.changed) {
				check();
				await writeBook(result.book, check);
				book = result.book;
				check();
			}
			state.erp.cursors[mode] = cursor;
			state.erp.pulled = result.changed;
		}
		state.erp = {
			...state.erp,
			complete: true,
			counts,
			revision: book.revision,
			at: Date.now(),
		};
		await persist();
		return state.erp;
	}
	async function remember(scope, check) {
		ensure(handle?.remember, "Sign in again to enable background sync.");
		const user = await handle.call("user");
		check();
		await handle.remember(user, scope, check);
	}
	async function trial(state, { start, end }, check) {
		const session = handle,
			target = profile;
		ensure(
			session &&
				state.erp?.site === session.site &&
				target?.company === state.erp?.target.company &&
				target.profile === state.erp.target.profile,
			"Connect to the mapped profile first.",
		);
		ensure(start && end && start <= end, "Check the trial balance dates.");
		check();
		let result;
		try {
			result = await session.call(
				"standaloneTrial",
				{ profile: target.profile, start, end },
				token,
			);
		} catch {
			throw Error(
				"Standalone: Check server version and unrestricted Accounts Manager access.",
			);
		}
		check();
		ensure(
			result?.company === target.company &&
				result.currency &&
				result.start === start &&
				result.end === end &&
				Array.isArray(result.accounts) &&
				Array.isArray(result.issues) &&
				result.totals?.length === 6 &&
				typeof result.balanced === "boolean",
			"Invalid trial balance.",
		);
		return result;
	}
	async function audit(state, book, check) {
		const session = handle,
			target = profile,
			csrf = token;
		ensure(
			session &&
				state.erp?.site === session.site &&
				target.profile === state.erp?.target.profile,
			"Connect to the mapped profile first.",
		);
		const records = recordsForERP(book, []).filter(
			(r) =>
				["Sale", "Return", "Purchases", "Expenses"].includes(r.kind) ||
				(stockAudit && ["Opening", "Adjustments"].includes(r.kind)),
		);
		const issues = [];
		let ledger = records.length > 0;
		for (let i = 0; i < records.length; i += 50) {
			check();
			const rows = records.slice(i, i + 50);
			let reply;
			try {
				reply = await session.call(
					"standaloneAudit",
					{ source: state.id, target, rows },
					csrf,
				);
			} catch {
				throw Error(
					"Standalone: Reconciliation interrupted. Check the server version and sign in again.",
				);
			}
			check();
			ensure(
				reply?.source === state.id &&
					Array.isArray(reply.results) &&
					reply.results.length === rows.length,
				"Incomplete reconciliation.",
			);
			ledger = ledger && reply.ledger_version === 1;
			for (const [j, r] of reply.results.entries()) {
				ensure(
					r.reference === rows[j].reference &&
						r.kind === rows[j].kind &&
						r.status,
					"Invalid reconciliation result.",
				);
				if (r.status !== "Matched")
					issues.push({ ...r, supplier: rows[j].supplier });
			}
		}
		return {
			stockAudit,
			ledger,
			checked: records.length,
			matched: records.length - issues.length,
			issues,
			at: Date.now(),
		};
	}
	return { inspect, push, disconnect, remember, audit, trial };
}
