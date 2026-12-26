import { availableReward } from "./offlineBalances.mjs";
import { registerCash, queueCash, queueFunding } from "./cashMovement.mjs";
import { customerRequest } from "./customerQueue.mjs";
import {
	localMeta,
	shiftStatus,
	countSheet,
	commitShift,
	replayShifts,
	hasWork,
} from "./offlineShifts.mjs";
import { catalogIndex, normalize } from "./catalogIndex.mjs";
import { discoverShift, openDeviceShift } from "./deviceShifts.mjs";
import { currentContext, prepare } from "./prepare.mjs";
import { policy, nextAttempt } from "./access.mjs";
import { openGrant, verifyGrant } from "./grant.mjs";

import {
	compatible,
	scopeOf,
	transfer,
	ownerStatus,
	checkClosure,
	recoveryCandidate,
	needsRecovery,
	recoverRegister,
} from "./handover.mjs";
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

function summary(context) {
	const { site, user, opening, profile: p } = context;
	return {
		site,
		user,
		opening,
		name: p.name,
		independent: !!context.independent,
		dedicated: !!context.register,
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
	tenderSummary,
	registerFor,
	restore,
	restoreBackground,
	forget,
	createReplay,
	login,
	progress = () => {},
	now = Date.now,
	generate = () => crypto.randomUUID(),
}) {
	let resuming = false,
		replay = null,
		refreshing = false,
		delivering = false,
		preparedSession = null;
	const index = catalogIndex(store);
	let offlinePreview = null;
	async function activeSnapshot() {
		const current = await store.active();
		if (!current?.meta.openingBalances) return current;
		const inv = await store.inventory();
		return { ...current, meta: localMeta(current.meta, inv.assignment) };
	}
	const readShift = (current, user) => registerFor(store, current, { user });
	async function baseline(meta, current) {
		if (
			!meta.rewardBook ||
			!current ||
			current.meta.rewardBook === meta.rewardBook
		)
			return;
		const { sales } = await readShift({ id: current.id, meta }, meta.user);
		meta.rewardBook.posted = sales
			.filter(
				(s) =>
					s.journal.state === "submitted" &&
					(s.invoice.loyalty_points ||
						s.data?.gift_card_redemptions?.length),
			)
			.map((s) => s.invoice.posa_client_request_id);
	}
	function runner(current, source, assignment, check, user) {
		const { meta } = current;
		return createReplay({
			read: () => readShift(current, user),
			call: (action, args, csrf) =>
				action === "handover"
					? ownerStatus(source.call, assignment)
					: source.call(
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
			generation: current.id,
			check,
			now,
			generate,
		});
	}
	async function drain(current, source, check, retry) {
		return replayShifts({
			store,
			current,
			source,
			check,
			read: readShift,
			retry,
			runner: (target, item, user) =>
				runner(target, source, item, check, user),
		});
	}
	function bind(current, source, assignment, ticket) {
		const check = () => {
			stillCurrent(ticket);
			view(current);
		};
		const cashier = access.user;
		const sales = runner(current, source, assignment, check, cashier);
		replay = async (trigger, id) => {
			check();
			const inv = await store.inventory();
			const a = inv.assignment;
			if (a?.serverClosed) return { state: "shiftClosed" };
			if (
				a?.independent &&
				a.state === "native" &&
				!a.start &&
				(trigger === "online_resume" || inv.pending || inv.reports)
			) {
				const owner = await ownerStatus(source.call, a);
				if (await checkClosure(store, current.meta, inv, owner, check))
					return { state: "shiftClosed" };
				check();
			}
			if (hasWork(inv.assignment)) {
				try {
					const status = await drain(current, source, check, id);
					if (status.state !== "ready") return status;
				} catch (error) {
					if (
						/Access denied|Invalid ERPNext session/.test(
							error.message,
						)
					)
						return { state: "auth" };
					if (error.review) return { state: "shiftReview" };
					throw error;
				}
			}
			check();
			if (assignment?.state !== "native") return { state: "ready" };
			return sales(trigger, id);
		};
	}
	async function verifySession(current, source, ticket, silent) {
		const { meta, id } = current;
		const check = () => {
			stillCurrent(ticket);
			view(current);
		};
		const inventory = await store.inventory();
		let assignment = inventory.assignment;
		if (hasWork(assignment)) {
			if (
				source.site !== meta.site ||
				(await source.call("user")) !== meta.user
			)
				throw Error("Invalid ERPNext session.");
			check();
			if (!silent) await source.remember?.(meta.user);
			check();
			session = source;
			bind(current, source, assignment, ticket);
			return;
		}
		let owner;
		if (assignment?.independent && assignment.state === "native") {
			owner = await ownerStatus(source.call, assignment);
			if (await checkClosure(store, meta, inventory, owner, check))
				throw Error("ERPNext closed this shift.");
			check();
		}
		const selected = await currentContext(
			source.site,
			source.call,
			meta.register,
		);
		check();
		if (
			selected.user !== meta.user ||
			selected.opening !== meta.opening ||
			JSON.stringify(selected.profile) !== JSON.stringify(meta.profile)
		)
			throw Error(
				"Profile, user or shift changed. Sign in and prepare again.",
			);
		check();
		if (
			(assignment?.state === "native" || assignment?.recovering) &&
			meta.bootstrap?.checkout?.terminal_version >= 11
		) {
			owner ??= await ownerStatus(source.call, assignment);
			check();
			if (
				assignment.recovering ||
				owner.state !== "Native" ||
				owner.marker !== assignment.marker ||
				owner.profile !== meta.profile.name ||
				owner.user !== meta.user ||
				owner.opening !== meta.opening
			) {
				try {
					if (
						silent ||
						!(await recoverRegister(
							{
								store,
								context: selected,
								call: source.call,
								check,
								generate,
								now,
							},
							inventory,
							owner,
						))
					)
						throw Error(
							"Access denied. Register retired or ownership changed. Sign in from terminal setup.",
						);
					assignment = (await store.inventory()).assignment;
					check();
				} catch (error) {
					await store.guard(id, { revoked: true, last: now() });
					throw error;
				}
			}
		}
		if (
			!silent &&
			assignment?.state === "native" &&
			assignment.scope === scopeOf(meta)
		)
			await source.remember?.(meta.user);
		check();
		session = source;
		bind(current, source, assignment, ticket);
	}
	async function remote(current, ticket, locked) {
		const source = locked?.source ?? session;
		const { meta } = current;
		const inventory = await store.inventory();
		const { assignment } = inventory;
		if (hasWork(assignment))
			throw Error("Check pending device shifts before live lookup.");
		if (
			(!locked && (!access?.token || !replay)) ||
			!source ||
			assignment?.state !== "native" ||
			assignment.scope !== scopeOf(meta)
		)
			throw Error("Sign in and enable sync first.");
		locked?.check();
		const owner = await ownerStatus(source.call, assignment);
		stillCurrent(ticket);
		locked?.check();
		if (
			await checkClosure(store, meta, inventory, owner, () =>
				stillCurrent(ticket),
			)
		)
			throw Error("ERPNext closed this shift.");
		if (
			owner.user !== meta.user ||
			owner.profile !== meta.profile.name ||
			owner.opening !== meta.opening ||
			owner.state !== "Native" ||
			owner.marker !== assignment.marker ||
			!owner.csrf_token
		) {
			if (locked) throw Error("Checkout: Register ownership changed.");
			await store.guard(current.id, { revoked: true, last: now() });
			stillCurrent(ticket);
			await lock();
			throw Error("Access denied. Terminal ownership changed.");
		}
		return { source, assignment, owner };
	}
	async function refresh(locked) {
		if (refreshing || delivering || busy) return { state: "busy" };
		refreshing = true;
		const ticket = revision;
		try {
			const current = await activeSnapshot();
			stillCurrent(ticket);
			if (!current || (!locked && !access?.token))
				throw Error("Unlock this terminal first.");
			if (locked) {
				locked.check();
				if (
					current.id !== locked.id ||
					current.guard.revoked ||
					current.guard.last > now() ||
					current.meta.prepared > now()
				)
					return { state: "review" };
			} else view(current);
			const before = await store.inventory();
			if (
				hasWork(before.assignment) ||
				before.pending ||
				(before.openCarts ?? before.drafts)
			)
				return { state: "deferred" };
			const { source, assignment } = await remote(
				current,
				ticket,
				locked,
			);
			const check = () => {
				stillCurrent(ticket);
				if (locked) return locked.check();
				if (session !== source || !replay)
					throw Error("Invalid ERPNext session.");
				view(current);
			};
			const expected = await currentContext(
				source.site,
				source.call,
				current.meta.register,
			);
			check();
			if (
				Object.keys(expected).some(
					(k) =>
						JSON.stringify(expected[k]) !==
						JSON.stringify(current.meta[k]),
				)
			)
				throw Error("Profile, user or shift changed. Prepare again.");
			const id = generate();
			await store.begin(id);
			const staged = new Map();
			const meta = await prepare(
				expected,
				async (...args) => {
					check();
					return source.call(...args);
				},
				async (page) => {
					check();
					await store.stage(id, page);
					if (!locked) {
						if (!staged.has(page.resource))
							staged.set(page.resource, []);
						staged.get(page.resource).push(page);
					}
				},
				async (resource, number, journal) => {
					check();
					if (number >= current.meta.pages[resource]) return null;
					if (journal && !locked)
						return index.previous(
							current.id,
							resource,
							number,
							check,
						);
					if (journal && store.projectedPage)
						return store.projectedPage(
							current.id,
							resource,
							number,
						);
					return store.page(current.id, resource, number);
				},
				current.meta,
				{ preserveAccess: !!locked, terminal: assignment.terminal },
			);
			await baseline(meta, current);
			check();
			if (
				(!locked &&
					!meta.cashiers.some((c) => c.user === access.user)) ||
				current.meta.cashiers.some(
					(c) => !meta.cashiers.some((next) => next.user === c.user),
				)
			)
				throw Error("Profile, cashier access changed. Prepare again.");
			await remote(current, ticket, locked);
			check();
			if (busy || delivering) return { state: "deferred" };
			busy = true;
			try {
				const after = await store.inventory();
				check();
				if (
					after.revision !== before.revision ||
					after.pending ||
					(after.openCarts ?? after.drafts) ||
					after.assignment?.marker !== assignment.marker
				)
					return { state: "deferred" };
				if (locked) {
					policy(meta, current.guard, now());
					await store.publishLocked(
						id,
						meta,
						{ ...current.guard, last: now() },
						current.id,
						before.revision,
					);
					return { state: "updated" };
				}
				policy(meta, {}, now(), access.expires);
				await store.publish(id, meta);
				stillCurrent(ticket);
				if (meta.incremental) index.publish(current.id, id, staged);
				else index.clear();
				access.id = id;
				const published = { id, meta, guard: {} };
				bind(published, source, assignment, ticket);
				return {
					state: "updated",
					info: view(published),
					downloaded: meta.downloaded,
					incremental: meta.incremental,
				};
			} finally {
				busy = false;
			}
		} finally {
			refreshing = false;
		}
	}
	let setup = null,
		closePreview = null;
	let session = null,
		context = null,
		access = null,
		busy = false,
		revision = 0;
	let job;
	function interruptBackground() {
		job?.abort();
	}
	// Host-only. No PIN unlock, renderer session or grant renewal.
	async function background() {
		if (
			!restoreBackground ||
			job ||
			busy ||
			delivering ||
			refreshing ||
			resuming ||
			session ||
			access ||
			setup ||
			context
		)
			return "busy";
		const task = new AbortController();
		job = task;
		const check = () => task.signal.throwIfAborted();
		let source;
		try {
			const current = await activeSnapshot();
			check();
			if (!current) return "idle";
			const { meta, guard } = current;
			const inv = await store.inventory();
			const a = inv.assignment;
			if (a?.serverClosed) return "shiftClosed";
			const queued = hasWork(a) || inv.pending || inv.reports;
			const catalog = !!store.publishLocked && a?.state === "native";
			if (!queued && !catalog) return "idle";
			if (!queued && (inv.openCarts ?? inv.drafts)) return "deferred";
			if (
				guard.revoked ||
				!a ||
				a.scope !== scopeOf(meta) ||
				(!hasWork(a) && a.state !== "native")
			)
				return "review";
			check();
			source = await restoreBackground(meta.site, meta.user, task.signal);
			check();
			if (!source || source.site !== meta.site) return "auth";
			let owner;
			if (a?.independent && a.state === "native" && !a.start && queued) {
				owner = await ownerStatus(source.call, a);
				if (await checkClosure(store, meta, inv, owner, check))
					return "shiftClosed";
				check();
			}
			if (hasWork(a)) {
				const result = await drain(current, source, check);
				if (result.state !== "ready") return result.state;
				if (a.state !== "native") return "idle";
			} else if ((await source.call("user")) !== meta.user) return "auth";
			check();
			const updateCatalog = async () => {
				if (!catalog) return "idle";
				check();
				return (await refresh({ source, check, id: current.id })).state;
			};
			if (!inv.pending && !inv.reports) return await updateCatalog();
			owner ??= await ownerStatus(source.call, a);
			check();
			if (
				owner.user !== meta.user ||
				owner.profile !== meta.profile.name ||
				owner.opening !== meta.opening ||
				owner.marker !== a.marker ||
				owner.state !== "Native"
			)
				return "review";
			let review = false;
			for (const user of new Set(meta.cashiers.map((c) => c.user))) {
				check();
				const reg = await readShift(current, user);
				const pending = reg.sales.filter(
					(s) => s.own && s.journal.state !== "submitted",
				);
				if (pending.some((s) => s.journal.state === "review"))
					review = true;
				if (
					!pending.some((s) => s.journal.state !== "review") &&
					!reg.cart?.shifts?.pending?.length
				)
					continue;
				check();
				const result = await runner(
					current,
					source,
					a,
					check,
					user,
				)("online_resume");
				if (result.state !== "ready") return result.state;
			}
			const after = await store.inventory();
			if (!after.pending && !after.reports) return await updateCatalog();
			return review ? "review" : "waiting";
		} catch (error) {
			if (task.signal.aborted) return "busy";
			if (error.message === "ERPNext closed this shift.")
				return "shiftClosed";
			if (/Access denied|Invalid ERPNext session/.test(error.message))
				return "auth";
			if (
				error.review ||
				/^(Checkout:|Profile,|User, POS Profile|POS configuration|Open a POS)/.test(
					error.message,
				)
			)
				return "review";
			throw error;
		} finally {
			try {
				await source?.clear();
			} finally {
				job = null;
			}
		}
	}
	async function lock() {
		index.clear();
		interruptBackground();
		revision++;
		setup = closePreview = offlinePreview = null;
		preparedSession = null;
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
		const current = await activeSnapshot();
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
		if (["login", "unlock", "forgetSession"].includes(action))
			interruptBackground();
		if (action === "lock") {
			await lock();
			return status();
		}
		if (action === "forgetSession") {
			if (resuming) throw Error("Another terminal operation is running.");
			await lock();
			await forget?.();
			return status();
		}
		if (action === "resumeSession") {
			if (replay) return { connected: true };
			if (busy || resuming)
				throw Error("Another terminal operation is running.");
			if (!restore || !access?.token) return { connected: false };
			resuming = true;
			const ticket = revision;
			let source;
			try {
				const current = await activeSnapshot();
				stillCurrent(ticket);
				view(current);
				const { assignment } = await store.inventory();
				if (
					(!hasWork(assignment) && assignment?.state !== "native") ||
					assignment.scope !== scopeOf(current.meta)
				)
					return { connected: false };
				stillCurrent(ticket);
				source = await restore(current.meta.site, current.meta.user);
				if (!source) return { connected: false };
				stillCurrent(ticket);
				await verifySession(current, source, ticket, true);
				return { connected: true };
			} catch (error) {
				await source?.clear();
				if (
					revision === ticket &&
					/Invalid ERPNext session|Access denied/.test(error.message)
				)
					await forget?.();
				if (
					revision === ticket &&
					/retired|Profile,|Open a POS/.test(error.message)
				) {
					const old = await activeSnapshot();
					stillCurrent(ticket);
					if (old && old.id === access?.id)
						await store.guard(old.id, {
							revoked: true,
							last: now(),
						});
					stillCurrent(ticket);
					await lock();
					throw Error("Terminal locked. Check the original opening.");
				}
				throw error;
			} finally {
				resuming = false;
			}
		}
		if (action === "refresh") {
			const activeSession = session;
			const ticket = revision;
			try {
				return await refresh();
			} catch (error) {
				if (
					activeSession &&
					activeSession === session &&
					revision === ticket
				) {
					if (
						/Profile,|opening changed|Open a POS|POS configuration changed|opening shift changed/.test(
							error.message,
						)
					) {
						const original = await activeSnapshot();
						stillCurrent(ticket);
						if (original && original.id === access?.id)
							await store.guard(original.id, {
								revoked: true,
								last: now(),
							});
						await lock();
						throw Error(
							"Terminal locked. Profile or access changed. Prepare online.",
						);
					}
					if (
						/Access denied|Invalid ERPNext session/.test(
							error.message,
						)
					) {
						replay = null;
						session = null;
						await activeSession.clear();
					}
				}
				throw error;
			}
		}
		if (action === "lookup" || action === "customerDesk") {
			const ticket = revision;
			const current = await activeSnapshot();
			stillCurrent(ticket);
			if (!current || !access?.token)
				throw Error("Unlock this terminal first.");
			view(current);
			if (action === "customerDesk") {
				if (["queue", "list", "flush"].includes(data?.operation)) {
					const inv = await store.inventory();
					const { meta } = current;
					const check = () => {
						stillCurrent(ticket);
						view(current);
					};
					check();
					if (
						inv.assignment?.state !== "native" ||
						inv.assignment.serverClosed ||
						inv.assignment.scope !== scopeOf(meta)
					)
						throw Error("Invalid register.");
					return customerRequest({
						store: store.customers,
						meta,
						cashier: access.user,
						operation: data.operation,
						fields: data.fields,
						generate,
						check,
						send: async (fields) => {
							const { source, owner, assignment } = await remote(
								current,
								ticket,
							);
							const reply = await source.call(
								"customerDesk",
								{
									opening: owner.opening,
									terminal: assignment.terminal,
									operation: "create",
									fields,
								},
								owner.csrf_token,
							);
							if (
								session !== source ||
								reply?.opening !== owner.opening
							)
								throw Error("Invalid customer response.");
							return reply;
						},
					});
				}
				if (
					![
						"options",
						"create",
						"credit",
						"loyalty",
						"gift",
					].includes(data?.operation)
				)
					throw Error("Invalid customer action.");
				if (["loyalty", "gift"].includes(data.operation)) {
					const check = () => {
						stillCurrent(ticket);
						view(current);
					};
					const { sales } = await readShift(current, access.user);
					check();
					return availableReward({
						meta: current.meta,
						store,
						kind: data.operation,
						fields: data.fields,
						sales,
						check,
						now,
						online: data.offline
							? null
							: async () => {
									const { source, owner, assignment } =
										await remote(current, ticket);
									const result = await source.call(
										"customerDesk",
										{
											opening: owner.opening,
											terminal: assignment.terminal,
											operation: data.operation,
											fields: data.fields,
										},
										owner.csrf_token,
									);
									if (
										session !== source ||
										result?.opening !== owner.opening
									)
										throw Error("Invalid reward response.");
									return result;
								},
					});
				}
				const { source, owner, assignment } = await remote(
					current,
					ticket,
				);
				const result = await source.call(
					"customerDesk",
					{
						opening: owner.opening,
						terminal: assignment.terminal,
						operation: data.operation,
						fields: data.fields,
					},
					owner.csrf_token,
				);
				stillCurrent(ticket);
				view(current);
				if (session !== source || result?.opening !== owner.opening)
					throw Error("Invalid customer response.");
				return result;
			}
			if (
				!["items", "customers"].includes(data?.resource) ||
				typeof data.query !== "string" ||
				!data.query.trim() ||
				data.query.length > 140
			)
				throw Error("Invalid search.");
			const { source, owner, assignment } = await remote(current, ticket);
			const reply = await source.call(
				"lookup",
				{
					opening: owner.opening,
					terminal: assignment.terminal,
					query: data.query.trim(),
					resource: data.resource,
				},
				owner.csrf_token,
			);
			stillCurrent(ticket);
			if (
				session !== source ||
				reply?.opening !== owner.opening ||
				reply.resource !== data.resource ||
				!Array.isArray(reply.rows)
			)
				throw Error("Invalid ERPNext lookup.");
			view(current);
			return reply.rows;
		}
		if (action === "sync") {
			if (delivering || busy) return { state: "busy" };
			delivering = true;
			try {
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
			} finally {
				delivering = false;
			}
		}
		if (busy || (resuming && ["login", "connect"].includes(action)))
			throw Error("Another terminal operation is running.");
		busy = true;
		try {
			if (action === "status") return await status();
			if (action === "login") {
				await lock();
				const ticket = revision;
				const next = await login(data);
				try {
					const user = await next.call("user");
					const work = (await store.inventory?.())?.assignment;
					if (hasWork(work)) {
						const current = await activeSnapshot();
						if (
							!current ||
							current.meta.site !== next.site ||
							current.meta.user !== user
						)
							throw Error(
								"Sign in to the original shift account.",
							);
						const status = await drain(current, next, () =>
							stillCurrent(ticket),
						);
						if (
							status.state !== "ready" ||
							hasWork((await store.inventory()).assignment)
						)
							throw Error(
								"Check pending device shifts. Retry after reconciliation.",
							);
					}
					let target;
					try {
						const discovery = await discoverShift(
							store,
							next,
							user,
							() => stillCurrent(ticket),
						);
						if (discovery.setup) {
							session = next;
							setup = discovery.setup;
							return { profiles: setup.profiles, recovered: setup.recovered };
						}
						target = discovery.target;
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
							const previous = await activeSnapshot();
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
					const previous = await activeSnapshot();
					const inventory = await store.inventory?.();
					let recover = false;
					if (inventory) {
						compatible(inventory, previous?.meta, target);
						if (
							previous &&
							scopeOf(previous.meta) === scopeOf(target) &&
							recoveryCandidate(target, inventory.assignment)
						) {
							const owner = await ownerStatus(
								next.call,
								inventory.assignment,
							);
							stillCurrent(ticket);
							recover = needsRecovery(target, inventory, owner);
						}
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
						recover,
						mode: inventory?.assignment?.state || "web",
						register:
							inventory?.assignment?.independent &&
							inventory.assignment.state !== "web"
								? inventory.assignment.marker
								: undefined,
						pending: inventory?.pending || 0,
						drafts: inventory?.drafts || 0,
					};
				} catch (error) {
					await next.clear();
					throw error;
				}
			}
			const ticket = revision;
			if (action === "openRegister") {
				if (!setup || !session || access)
					throw Error("Sign in before opening a register.");
				context = await openDeviceShift(
					store,
					session,
					setup,
					data,
					generate,
					() => stillCurrent(ticket),
				);
				setup = null;
				return {
					...summary(context),
					mode: "arming",
					register: context.register,
					pending: 0,
					drafts: 0,
				};
			}
			if (action === "release" || action === "previewClose") {
				if ((await store.inventory()).assignment?.cashPending)
					throw Error(
						"Checkout: Check the pending cash movement first.",
					);
				if (hasWork((await store.inventory()).assignment))
					throw Error(
						"Check pending device shifts before closing online.",
					);
				if (!session || refreshing || delivering || resuming)
					throw Error("Sign in and wait for sync to finish.");
				let target = context;
				if (access) {
					const current = await activeSnapshot();
					view(current);
					const { assignment } = await store.inventory();
					if (
						!replay ||
						!assignment?.independent ||
						assignment.state !== "native" ||
						assignment.scope !== scopeOf(current.meta) ||
						data?.register !== assignment.marker
					)
						throw Error("Check the active device register.");
					target = current.meta;
					stillCurrent(ticket);
				}
				if (!target)
					throw Error("Sign in before finishing this register.");
				let reconciliation;
				if (target.register) {
					if (action === "previewClose") {
						const inv = await store.inventory();
						const key = inv.assignment;
						if (
							inv.pending ||
							inv.drafts ||
							key?.marker !== target.register ||
							key.scope !== scopeOf(target)
						)
							throw Error(
								"Check the register. Sync sales, clear carts and close local cashier shifts first.",
							);
						const owner = await ownerStatus(session.call, key);
						stillCurrent(ticket);
						if (
							owner.state !== "Native" ||
							owner.opening !== target.opening ||
							owner.marker !== key.marker
						)
							throw Error("Invalid register status.");
						const result = await session.call(
							"previewClose",
							{ opening: target.opening, terminal: key.terminal },
							owner.csrf_token,
						);
						stillCurrent(ticket);
						if (
							result?.opening !== target.opening ||
							!Array.isArray(result.rows)
						)
							throw Error("Invalid closing summary.");
						closePreview = {
							...result,
							marker: key.marker,
							revision: inv.revision,
						};
						return result;
					}
					if (
						closePreview?.marker !== target.register ||
						closePreview.revision !==
							(await store.inventory()).revision ||
						!Array.isArray(data?.counts) ||
						data.counts.length !== closePreview.rows.length ||
						data.counts.some((n) => !Number.isFinite(n) || n < 0)
					)
						throw Error(
							"Check the closing counts and refresh the shift summary.",
						);
					reconciliation = {
						rows: closePreview.rows,
						invoices: closePreview.invoices,
						counts: data.counts,
					};
				} else if (action === "previewClose")
					throw Error("Invalid register type.");
				const backup = await transfer({
					reconciliation,
					store,
					context: target,
					call: session.call,
					activate: false,
					check: () => stillCurrent(ticket),
					generate,
					now,
				});
				await forget?.();
				await lock();
				return { backup };
			}
			if (action === "prepare") {
				if (!context || !session)
					throw Error("Sign in to ERPNext first.");
				if (refreshing)
					throw Error("Another terminal operation is running.");
				const expected = context,
					source = session;
				const id = generate();
				const confirm = await currentContext(
					source.site,
					source.call,
					expected.register,
				);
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
					undefined,
					undefined,
					{
						terminal: (await store.inventory?.())?.assignment
							?.terminal,
					},
				);
				stillCurrent(ticket);
				policy(meta, {}, now());
				const inv = await store.inventory?.();
				if (inv) {
					const previous = await activeSnapshot();
					compatible(inv, previous?.meta, meta);
					await baseline(meta, previous);
					if (inv.pending || inv.drafts) {
						const old = (await activeSnapshot()).meta;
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
					const options = {
						store,
						context: expected,
						call: source.call,
						check: () => stillCurrent(ticket),
						generate,
						now,
					};
					const latest = await store.inventory();
					const recovered =
						recoveryCandidate(expected, latest.assignment) &&
						(await recoverRegister(
							options,
							latest,
							await ownerStatus(source.call, latest.assignment),
						));
					if (!recovered)
						await transfer({
							...options,
							activate: true,
							direct: data.direct === true,
						});
				}
				stillCurrent(ticket);
				if (
					!meta.onlineCashier ||
					(data?.activate &&
						data?.direct &&
						meta.bootstrap?.checkout?.terminal_version >= 11)
				) {
					if (
						data?.activate &&
						data?.direct &&
						data?.hybrid === true
					) {
						await source.remember?.(meta.user);
						stillCurrent(ticket);
						context = null;
						preparedSession = { id, until: now() + 120000 };
						const held = session;
						const timer = setTimeout(() => {
							if (session === held && preparedSession?.id === id)
								void lock();
						}, 120000);
						timer.unref?.();
					} else await lock();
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
			const current = await activeSnapshot();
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
				if (preparedSession && session) {
					const held = preparedSession;
					preparedSession = null;
					if (held.id === id && now() < held.until) {
						const { assignment } = await store.inventory();
						stillCurrent(ticket);
						if (
							assignment?.state === "native" &&
							assignment.scope === scopeOf(meta)
						) {
							bind(current, session, assignment, ticket);
							return { ...view(current), connected: true };
						}
					}
					const expired = session;
					session = null;
					await expired.clear();
				}
				return view(current);
			}
			if (action === "registerCash") {
				if (delivering || refreshing || resuming || !access?.token)
					throw Error(
						"Check that the terminal is unlocked and idle.",
					);
				const check = () => {
					stillCurrent(ticket);
					view(current);
				};
				check();
				const inv = await store.inventory();
				check();
				if (inv.assignment?.scope !== scopeOf(meta))
					throw Error("Invalid cash movement scope.");
				if (["Issue", "Top Up"].includes(data?.operation)) {
					const { sales } = await readShift(current, access.user);
					check();
					return await queueFunding({
						store,
						meta,
						access,
						now,
						generate,
						check,
						data,
						sales,
						inv,
					});
				}
				if (data?.offline || hasWork(inv.assignment)) {
					return await queueCash({
						store,
						meta,
						token: access.token,
						now,
						generate,
						check,
						data,
					});
				}
				const { source, owner, assignment } = await remote(
					current,
					ticket,
				);
				return await registerCash({
					store,
					meta,
					check,
					generate,
					data,
					call: (args) =>
						source.call(
							"registerCash",
							{
								...args,
								opening: owner.opening,
								terminal: assignment.terminal,
								token: access.token,
							},
							owner.csrf_token,
						),
				});
			}
			if (action === "localShift") {
				if (delivering || refreshing || resuming || !access?.token)
					throw Error(
						"Check that the terminal is unlocked and idle.",
					);
				const check = () => {
					stillCurrent(ticket);
					view(current);
				};
				check();
				await store.guard(id, { ...guard, last: now() });
				if (data?.preview === true) {
					offlinePreview = null;
					offlinePreview = await countSheet(
						current,
						await store.inventory(),
						readShift,
						tenderSummary,
					);
					check();
					const { opening, rows, invoices } = offlinePreview;
					return {
						opening: meta.opening,
						starting: opening,
						rows,
						invoices,
					};
				}
				const next = await commitShift({
					store,
					current,
					access,
					preview: offlinePreview,
					counts: data?.counts,
					generate,
					now,
					check,
				});
				offlinePreview = null;
				check();
				const updated = await activeSnapshot();
				check();
				if (session && replay) bind(updated, session, next, ticket);
				return view(updated);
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
					await verifySession(current, source, ticket, false);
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
				const serverClosed = !!assignment?.serverClosed;
				if (
					serverClosed &&
					!["read", "history", "receipt", "backup"].includes(data?.op)
				)
					throw Error("ERPNext closed this shift.");
				const enabled =
					!serverClosed &&
					assignment?.state === "native" &&
					assignment.scope === scopeOf(meta);
				if (
					assignment?.local &&
					!enabled &&
					!["read", "history", "receipt", "backup"].includes(data?.op)
				)
					throw Error("Checkout: Open a new device shift first.");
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
						"Billing is disabled. Prepare this register online.",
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
					const owner = await ownerStatus(
						currentSession.call,
						assignment,
					);
					check();
					if (
						owner.opening !== meta.opening ||
						owner.user !== meta.user ||
						owner.profile !== meta.profile.name ||
						owner.marker !== assignment.marker ||
						owner.state !== "Native"
					)
						throw Error(
							"Checkout: Confirm Windows handover online.",
						);
					return { currentSession, owner };
				};
				const result = await checkout({
					index,
					current,
					access,
					store,
					command: data,
					reward: async (operation, fields) => {
						const { currentSession, owner } =
							await verifiedSession();
						const result = await currentSession.call(
							"customerDesk",
							{
								operation,
								fields,
								terminal: assignment.terminal,
								opening: owner.opening,
							},
							owner.csrf_token,
						);
						check();
						if (result?.opening !== meta.opening)
							throw Error("Invalid balance response.");
						return result;
					},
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
				if (data?.op === "history") {
					const inv = await store.inventory();
					return {
						...result,
						...shiftStatus(meta, inv.assignment),
						devicePending: inv.pending,
						deviceCarts: inv.drafts,
					};
				}
				return data?.op === "read"
					? {
							...result,
							enabled,
							serverClosed,
							canFund: !!(
								enabled &&
								access.supervisor &&
								meta.rewardBook?.reservation === 1 &&
								assignment?.dedicated &&
								meta.bootstrap.checkout?.gift_funding
							),
							lastFunding: access.supervisor
								? assignment?.lastFunding
								: undefined,
							cashPending: !!assignment?.cashPending,
							...shiftStatus(meta, assignment),
							register:
								enabled && assignment.independent
									? assignment.marker
									: undefined,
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
					let page = 0;
					page < meta.pages[resource] && results.length < 31;
					page++
				) {
					const rows = await index.page(id, resource, page, () =>
						stillCurrent(ticket),
					);
					for (const row of rows) {
						if (
							resource === "items" &&
							group &&
							row.item_group !== group
						)
							continue;
						if (
							needle &&
							!index.matches(row, labels[resource], words)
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
						index,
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
				const old = await activeSnapshot();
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
	return { run, lock, background, interruptBackground };
}
