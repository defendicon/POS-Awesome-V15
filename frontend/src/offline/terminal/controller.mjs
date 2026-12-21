import { currentContext, prepare } from "./prepare.mjs";
import { policy, nextAttempt } from "./access.mjs";
import { openGrant, verifyGrant } from "./grant.mjs";

import { compatible, scopeOf, transfer } from "./handover.mjs";
const labels = {
	items: [
		"item_code",
		"item_name",
		"stock_uom",
		"barcodes",
		"item_barcode",
		"item_group",
		"batch_no_data",
		"serial_no_data",
		"item_uoms",
	],
	customers: [
		"name",
		"customer_name",
		"mobile_no",
		"default_price_list",
		"customer_group",
	],
	prices: [
		"item_code",
		"price_list",
		"price_list_rate",
		"currency",
		"uom",
		"customer",
		"valid_from",
		"valid_upto",
	],
	stock: ["item_code", "warehouse", "actual_qty"],
};
const normalize = (s) => String(s).normalize("NFKC").toLowerCase().trim();
function summary(context) {
	const { site, user, opening, profile: p } = context;
	return {
		site,
		user,
		opening,
		name: p.name,
		company: p.company,
		warehouse: p.warehouse,
		currency: p.currency,
		priceList: p.selling_price_list,
	};
}

// Only the trusted host can hold the ERP session, decrypt pages and publish.
export function terminal({
	store,
	checkout,
	registerFor,
	createReplay,
	login,
	progress = () => {},
	now = Date.now,
	generate = () => crypto.randomUUID(),
}) {
	let replay = null;
	let session = null,
		context = null,
		access = null,
		busy = false,
		revision = 0;
	async function lock() {
		revision++;
		replay = null;
		access = context = null;
		const previous = session;
		session = null;
		if (previous) await previous.clear();
	}
	function stillCurrent(ticket) {
		if (ticket !== revision)
			throw Error("Terminal locked. Please sign in again.");
	}
	async function status() {
		const current = await store.active();
		const options =
			current && !current.guard.revoked
				? current.meta.cashiers
						.filter(
							(e) => e.offline_access.expires_at * 1000 > now(),
						)
						.map((e) => ({
							name: e.full_name || e.user,
							user: e.user,
						}))
				: [];
		return { prepared: Boolean(current), cashiers: options };
	}
	function view(current) {
		const { id, meta, guard } = current;
		if (access?.id !== id) throw Error("Unlock this terminal first.");
		const { stale, maxHours } = policy(meta, guard, now(), access.expires);
		return {
			...summary(meta),
			stale,
			maxHours,
			counts: meta.counts,
			prepared: meta.prepared,
			cashier: access.user,
			billing: Boolean(access.token),
			expires: access.expires,
			offlineUsers: meta.cashiers.filter(
				(e) => e.offline_access.expires_at * 1000 > now(),
			).length,
		};
	}
	async function run(action, data) {
		if (action === "lock") {
			await lock();
			return status();
		}
		if (action === "sync") {
			const runner = replay;
			if (!runner) return { state: "auth" };
			const result = await runner(
				data?.id
					? "user_action"
					: data?.resume
						? "online_resume"
						: "timer",
				data?.id,
			);
			if (result.state === "auth" && runner === replay) {
				replay = null;
				const previous = session;
				session = null;
				await previous.clear();
			}
			return result;
		}
		if (busy) throw Error("Another terminal operation is running.");
		busy = true;
		try {
			if (action === "status") return await status();
			if (action === "login") {
				await lock();
				const ticket = revision;
				const next = await login(data);
				try {
					const user = await next.call("user");
					let target;
					try {
						target = await currentContext(next.site, next.call);
						if (target.user !== user)
							throw Error(
								"Invalid ERPNext session. Sign in again.",
							);
					} catch (error) {
						if (
							/Access denied|Open a POS|Profile,|Invalid ERPNext session/.test(
								error.message,
							)
						) {
							const previous = await store.active();
							if (
								previous?.meta.site === next.site &&
								previous.meta.user === user
							)
								await store.guard(previous.id, {
									revoked: true,
									last: now(),
								});
						}
						throw error;
					}
					const previous = await store.active();
					const inventory = await store.inventory?.();
					if (inventory) {
						compatible(inventory, previous?.meta, target);
						if (
							(inventory.pending || inventory.drafts) &&
							JSON.stringify(previous.meta.profile) !==
								JSON.stringify(target.profile)
						)
							throw Error(
								"Handover: Resolve the old work with the original profile before switching settings.",
							);
					}
					if (
						previous?.meta.site === next.site &&
						previous.meta.user === user &&
						(previous.meta.opening !== target.opening ||
							JSON.stringify(previous.meta.profile) !==
								JSON.stringify(target.profile))
					)
						await store.guard(previous.id, {
							revoked: true,
							last: now(),
						});
					stillCurrent(ticket);
					session = next;
					context = target;
					return {
						...summary(target),
						mode: inventory?.assignment?.state || "web",
						pending: inventory?.pending || 0,
						drafts: inventory?.drafts || 0,
					};
				} catch (error) {
					await next.clear();
					throw error;
				}
			}
			const ticket = revision;
			if (action === "release") {
				if (!context || !session || access)
					throw Error("Sign in before returning this till.");
				const backup = await transfer({
					store,
					context,
					call: session.call,
					activate: false,
					check: () => stillCurrent(ticket),
					generate,
					now,
				});
				await lock();
				return { backup };
			}
			if (action === "prepare") {
				if (!context || !session)
					throw Error("Sign in to ERPNext first.");
				const expected = context,
					source = session;
				const id = generate();
				const confirm = await currentContext(source.site, source.call);
				if (JSON.stringify(expected) !== JSON.stringify(confirm))
					throw Error("Your opening changed. Sign in again.");
				await store.begin(id);
				const meta = await prepare(
					expected,
					source.call,
					async (page) => {
						stillCurrent(ticket);
						await store.stage(id, page);
						progress({
							resource: page.resource,
							count: page.count,
						});
					},
				);
				stillCurrent(ticket);
				policy(meta, {}, now());
				const inv = await store.inventory?.();
				if (inv) {
					compatible(inv, (await store.active())?.meta, meta);
					if (inv.pending || inv.drafts) {
						const old = (await store.active()).meta;
						if (
							JSON.stringify(old.profile) !==
								JSON.stringify(meta.profile) ||
							old.cashiers.some(
								(c) =>
									!meta.cashiers.some(
										(e) => e.user === c.user,
									),
							)
						)
							throw Error(
								"Handover: Resolve current work before changing profile or cashier access.",
							);
					}
				}
				await store.publish(id, meta);
				stillCurrent(ticket);
				if (data?.activate === true) {
					if (!meta.cashiers.length)
						throw Error(
							"Handover: Configure offline cashier PIN access first.",
						);
					await transfer({
						store,
						context: expected,
						call: source.call,
						activate: true,
						direct: data.direct === true,
						check: () => stillCurrent(ticket),
						generate,
						now,
					});
				}
				stillCurrent(ticket);
				if (
					!meta.onlineCashier ||
					(data?.activate &&
						data?.direct &&
						meta.bootstrap?.checkout?.terminal_version >= 11)
				) {
					await lock();
					return {
						locked: true,
						...(await status()),
						counts: meta.counts,
					};
				}
				access = {
					id,
					user: meta.onlineCashier,
					expires: now() + 15 * 60000,
				};
				return view({ id, meta, guard: {} });
			}
			const current = await store.active();
			if (!current) throw Error("Prepare an open shift online first.");
			const { id, meta, guard } = current;
			if (action === "unlock") {
				if (access)
					throw Error(
						"Terminal locked session required. Lock before switching.",
					);
				if (
					!data ||
					typeof data.pin !== "string" ||
					!/^\d{4,8}$/.test(data.pin)
				)
					throw Error("Enter the cashier PIN.");
				const employee = meta.cashiers.find(
					(e) => e.user === data.user,
				);
				if (!employee) throw Error("Unknown cashier.");
				const expires = employee.offline_access.expires_at * 1000;
				policy(meta, guard, now(), expires);
				if (guard.locked_until > now())
					throw Error(
						"Too many attempts. Try again in five minutes.",
					);
				let token;
				try {
					token = await openGrant(
						employee.offline_access,
						data.pin,
						meta.profile.name,
						employee.user,
						meta.user,
					);
				} catch {
					await store.guard(id, {
						...nextAttempt(guard, now()),
						last: now(),
					});
					throw Error("Invalid PIN or expired offline access.");
				}
				await store.guard(id, { last: now() });
				stillCurrent(ticket);
				access = {
					id,
					user: employee.user,
					expires,
					token,
					supervisor:
						verifyGrant(
							token,
							meta.profile.name,
							employee.user,
							meta.user,
						).supervisor === true,
				};
				return view(current);
			}
			if (action === "connect" || action === "official") {
				const check = () => {
					stillCurrent(ticket);
					view(current);
					if (!access.token)
						throw Error("Unlock with cashier PIN first.");
				};
				check();
				if (action === "official") {
					if (!session || !replay)
						throw Error("Sign in for the official receipt.");
					const saved = await checkout({
						current,
						access,
						store,
						command: { op: "receipt", id: data.id },
						now,
						check,
					});
					check();
					if (!saved.erp) throw Error("Invalid receipt");
					await session.official(saved);
					return { opened: true };
				}
				if (replay) return { connected: true };
				const source = await login(meta.site);
				try {
					const selected = await currentContext(
						source.site,
						source.call,
					);
					check();
					if (
						selected.user !== meta.user ||
						selected.opening !== meta.opening ||
						JSON.stringify(selected.profile) !==
							JSON.stringify(meta.profile)
					)
						throw Error(
							"Profile, user or shift changed. Sign in and prepare again.",
						);
					const assignment = (await store.inventory()).assignment;
					check();
					if (
						assignment?.state === "native" &&
						meta.bootstrap?.checkout?.terminal_version >= 11
					) {
						const owner = await source.call("handover");
						check();
						if (
							owner.state !== "Native" ||
							owner.marker !== assignment.marker ||
							owner.opening !== meta.opening
						) {
							await store.guard(id, {
								revoked: true,
								last: now(),
							});
							throw Error(
								"Access denied. This terminal was retired. Preserve the database for reconciliation.",
							);
						}
					}
					session = source;
					const cashier = access;
					replay = createReplay({
						read: () => registerFor(store, current, cashier),
						call: (action, args, csrf) =>
							source.call(
								action,
								["submit", "exchange", "shiftReport"].includes(
									action,
								) &&
									assignment?.state === "native" &&
									assignment.scope === scopeOf(meta)
									? { ...args, terminal: assignment.terminal }
									: args,
								csrf,
							),
						meta,
						generation: id,
						check,
						now,
						generate,
					});
					return { connected: true };
				} catch (error) {
					await source.clear();
					throw error;
				}
			}
			if (action === "checkout") {
				const check = () => {
					stillCurrent(ticket);
					view(current);
				};
				check();
				await store.guard(id, { ...guard, last: now() });
				check();
				const { assignment, pending, drafts } = await store.inventory();
				const enabled =
					assignment?.state === "native" &&
					assignment.scope === scopeOf(meta);
				if (
					!enabled &&
					![
						"read",
						"history",
						"receipt",
						"remove",
						"cancel",
						"backup",
					].includes(data?.op)
				)
					throw Error(
						"Handover: Billing is disabled. Prepare and activate this opening online.",
					);
				if (data?.op === "backup") {
					const backup = await store.backup();
					check();
					return { backup };
				}
				const verifiedSession = async () => {
					check();
					if (!enabled || !session || !replay)
						throw Error(
							"Checkout: Enable sync to verify this sale.",
						);
					const currentSession = session;
					const owner = await currentSession.call("handover");
					check();
					if (
						owner.opening !== meta.opening ||
						owner.user !== meta.user ||
						owner.profile !== meta.profile.name ||
						owner.state !== "Native"
					)
						throw Error(
							"Checkout: Confirm Windows handover online.",
						);
					return { currentSession, owner };
				};
				const result = await checkout({
					current,
					access,
					store,
					command: data,
					review: async (request) => {
						const { currentSession, owner } =
							await verifiedSession();
						const result = await currentSession.call(
							"review",
							request,
							owner.csrf_token,
						);
						check();
						return result;
					},
					exchange: async (intent) => {
						const { currentSession, owner } =
							await verifiedSession();
						return currentSession.call(
							"exchange",
							{
								terminal: assignment.terminal,
								client_request_id: intent.id,
								return_invoice: {
									...intent.credit,
									_posa_offline_cashier_token: access.token,
								},
								sale_invoice: {
									...intent.sale,
									_posa_offline_cashier_token: access.token,
								},
							},
							owner.csrf_token,
						);
					},
					source: async (kind, name) => {
						check();
						if (!session || !replay || !enabled)
							throw Error(
								"Checkout: Sign in and enable sync to verify the original document.",
							);
						const result = await session.call("source", {
							kind,
							name,
							opening: meta.opening,
							company: meta.profile.company,
							pos_profile: meta.profile.name,
						});
						check();
						if (
							!result ||
							result.kind !== kind ||
							result.name !== name ||
							result.user !== meta.user ||
							result.opening !== meta.opening ||
							result.currency !== meta.profile.currency
						)
							throw Error("Checkout: Source scope mismatch.");
						return result;
					},
					check,
					now,
				});
				check();
				return data?.op === "read"
					? {
							...result,
							enabled,
							devicePending: pending,
							deviceCarts: drafts,
						}
					: result;
			}
			if (action === "search") {
				view(current);
				const { resource, query, offset = 0, group = "" } = data || {};
				if (
					!Object.hasOwn(labels, resource) ||
					typeof query !== "string" ||
					query.length > 140 ||
					!Number.isSafeInteger(offset) ||
					offset < 0 ||
					typeof group !== "string" ||
					group.length > 250
				)
					throw Error("Invalid search.");
				let skipped = 0;
				const needle = normalize(query),
					words = needle.split(/\s+/),
					results = [];
				for (
					let index = 0;
					index < meta.pages[resource] && results.length < 31;
					index++
				) {
					stillCurrent(ticket);
					const { rows } = await store.page(id, resource, index);
					for (const row of rows) {
						if (
							resource === "items" &&
							group &&
							row.item_group !== group
						)
							continue;
						if (
							needle &&
							!words.every((word) =>
								labels[resource].some((key) => {
									const value = row[key];
									return (
										value != null &&
										normalize(
											typeof value === "object"
												? JSON.stringify(value)
												: value,
										).includes(word)
									);
								}),
							)
						)
							continue;
						if (skipped++ < offset) continue;
						const result = {};
						for (const key of labels[resource])
							if (["string", "number"].includes(typeof row[key]))
								result[key] = String(row[key]).slice(0, 250);
						if (
							needle &&
							(resource === "items" || resource === "customers")
						) {
							const codes =
								resource === "customers"
									? [row.name, row.mobile_no]
									: [
											row.item_code,
											row.item_barcode,
											...(Array.isArray(row.barcodes)
												? row.barcodes.map(
														(b) => b?.barcode ?? b,
													)
												: []),
										];
							if (
								codes.some(
									(v) => v != null && normalize(v) === needle,
								)
							)
								result.exact = true;
						}
						results.push(result);
						if (results.length === 31) break;
					}
				}
				stillCurrent(ticket);
				const more = results.length > 30;
				if (more) results.pop();
				let list, customerName, groups;
				if (
					resource === "items" &&
					data.preview &&
					access.token &&
					results.length
				) {
					const check = () => {
						stillCurrent(ticket);
						view(current);
					};
					const preview = await checkout({
						current,
						access,
						store,
						command: {
							op: "preview",
							codes: results.map((r) => r.item_code),
						},
						check,
						now,
					});
					check();
					groups = preview.groups;
					list = preview.list;
					customerName = preview.customerName;
					results.forEach((r, i) =>
						Object.assign(r, preview.rows[i]),
					);
				}
				const info = view(current);
				await store.guard(id, { ...guard, last: now() });
				stillCurrent(ticket);
				return { info, results, more, list, customerName, groups };
			}
			throw Error("Unsupported terminal operation.");
		} catch (error) {
			if (
				/Access denied|Invalid ERPNext session|opening shift changed|opening changed|Open a POS shift/.test(
					error.message,
				) &&
				session
			) {
				const old = await store.active();
				if (
					old &&
					old.meta.site === session.site &&
					old.meta.user === context?.user
				)
					await store.guard(old.id, { revoked: true, last: now() });
				await lock();
			}
			throw error;
		} finally {
			busy = false;
		}
	}
	return { run, lock };
}
