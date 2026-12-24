import { replayCash } from "./cashMovement.mjs";
import { scopeOf } from "./handover.mjs";

const fail = (message) => {
	throw Error("Checkout: " + message);
};
const scoped = (meta, entry) => ({
	...meta,
	opening: entry.opening,
	register: entry.marker,
	openingBalances: entry.balances,
});
export const hasWork = (a) =>
	!!(a?.queue?.length || a?.start || a?.cashQueue?.length);
export function localMeta(meta, a) {
	if (!a?.local) return meta;
	if (a.site !== meta.site || a.user !== meta.user)
		fail("Wrong device account.");
	const result = scoped(meta, a);
	if (a.scope !== scopeOf(result)) fail("Wrong device shift scope.");
	return result;
}
export function shiftStatus(meta, a) {
	if (!meta.openingBalances || !a?.dedicated || a.scope !== scopeOf(meta))
		return {};
	return {
		deviceOpening: meta.opening,
		localShifts: true,
		deviceIdle: ["idle", "web"].includes(a.state),
		queuedShifts: (a.queue?.length || 0) + (a.start ? 1 : 0),
		queuedCash:
			(a.cashQueue?.length || 0) +
			(a.queue || []).reduce((n, r) => n + (r.cashQueue?.length || 0), 0),
	};
}

export async function countSheet(current, inv, read, tenderSummary) {
	const { meta } = current,
		a = inv.assignment;
	const status = shiftStatus(meta, a);
	if (a?.cashPending) fail("Check the pending cash movement first.");
	if (a?.serverClosed) fail("ERPNext closed this shift.");
	if (!status.localShifts || !["idle", "web", "native"].includes(a.state))
		fail("Prepare the device shift online.");
	if (
		inv.openCarts ||
		inv.activeShifts ||
		(inv.activeShifts === undefined && inv.drafts)
	)
		fail("Clear drafts and carts and close cashier shifts first.");
	const opening = status.deviceIdle;
	const rows = Object.entries(meta.openingBalances).map(([mode, value]) => ({
		mode,
		currency: meta.companyCurrency,
		expected: opening ? 0 : value,
	}));
	let invoices = 0;
	const cashiers = [];
	if (!opening) {
		for (const user of new Set(meta.cashiers.map((e) => e.user))) {
			const reg = await read(current, user);
			if (reg.revision !== inv.revision)
				fail("Register changed. Reload the counts.");
			const cart = reg.cart;
			if (
				cart?.lines?.length ||
				cart?.parked?.length ||
				cart?.exchange ||
				cart?.shifts?.active
			)
				fail("Finish all carts and cashier shifts first.");
			const sales = reg.sales.filter((s) => s.own);
			if (sales.length || cart?.shifts?.pending?.length)
				cashiers.push(user);
			invoices += sales.length;
			for (const total of tenderSummary(
				sales,
				meta.bootstrap.checkout.precision,
			)) {
				let row = rows.find(
					(r) =>
						r.mode === total.mode && r.currency === total.currency,
				);
				if (!row) {
					row = {
						mode: total.mode,
						currency: total.currency,
						expected: 0,
					};
					rows.push(row);
				}
				row.expected = Number(
					(row.expected + total.pending + total.submitted).toFixed(
						meta.bootstrap.checkout.precision ?? 2,
					),
				);
			}
		}
	}
	if (!opening && a.giftTotal) {
		const cash = rows.find(
			(r) => r.mode === a.giftMode && r.currency === meta.companyCurrency,
		);
		if (!cash) fail("Check gift card cash account before closing.");
		cash.expected = Number(
			(cash.expected + a.giftTotal).toFixed(
				meta.bootstrap.checkout.precision ?? 2,
			),
		);
	}
	if (!opening && a.cashMovement?.total) {
		const row = rows.find(
			(r) =>
				r.mode === a.cashMovement.mode &&
				r.currency === meta.companyCurrency,
		);
		if (!row) fail("Check cash movements online before closing.");
		row.expected = Number(
			(row.expected - a.cashMovement.total).toFixed(
				meta.bootstrap.checkout.precision ?? 2,
			),
		);
	}
	if (!rows.length) fail("No payment methods prepared.");
	return {
		opening,
		rows,
		invoices,
		cashiers,
		revision: inv.revision,
		marker: a.marker,
	};
}

// One revision-checked vault write seals the completed shift and stops its writer.
// Sales stay in their original register scope, including their immutable IDs.
export async function commitShift({
	store,
	current,
	access,
	preview,
	counts,
	generate,
	now,
	check,
}) {
	const inv = await store.inventory(),
		old = inv.assignment,
		meta = current.meta;
	if (
		old?.serverClosed ||
		!preview ||
		preview.revision !== inv.revision ||
		preview.marker !== old.marker ||
		!Array.isArray(counts) ||
		counts.length !== preview.rows.length ||
		counts.some((n) => !Number.isFinite(n) || n < 0)
	)
		fail("Reload the shift and enter every count.");
	const capture = { token: access.token, at: new Date(now()).toISOString() };
	const queue = old.queue || [];
	const base = {
		local: true,
		independent: true,
		dedicated: true,
		device: old.device,
		giftHistory: old.giftHistory,
		rewardOrigin:
			meta.rewardBook?.marker === old.marker
				? old.marker
				: (old.rewardOrigin ?? null),
		site: meta.site,
		user: meta.user,
	};
	let next;
	if (preview.opening) {
		if (
			old.state === "web" &&
			(old.rewardsReleased || !old.local) &&
			meta.rewardBook?.reservation === 1
		)
			base.rewardOrigin = null;
		const marker = generate(),
			opening = "POSA-OFF-" + marker;
		const balances = Object.fromEntries(
			preview.rows.map((row, i) => [row.mode, counts[i]]),
		);
		next = {
			...base,
			queue,
			marker,
			opening,
			balances,
			terminal: generate(),
			state: "native",
			scope: scopeOf({ ...meta, opening }),
			start: { ...capture, previous: old.marker },
		};
	} else {
		const entry = {
			...base,
			giftHistory: undefined,
			marker: old.marker,
			terminal: old.terminal,
			opening: meta.opening,
			scope: old.scope,
			state: "native",
			balances: meta.openingBalances,
			start: old.start,
			cashQueue: old.cashQueue,
			cashMovement: old.cashMovement,
			cashiers: preview.cashiers,
			end: capture,
			counted: preview.rows.map(({ mode, currency }, i) => ({
				mode,
				currency,
				amount: counts[i],
			})),
		};
		next = {
			...base,
			scope: old.scope,
			marker: old.marker,
			opening: meta.opening,
			balances: entry.balances,
			queue: [...queue, entry],
			state: "idle",
			terminal: "",
		};
	}
	check();
	await store.mark(inv.revision, next);
	return next;
}

export async function replayShifts({
	store,
	current,
	source,
	check,
	runner,
	read,
	retry,
}) {
	const { meta } = current;
	const call = source.call;
	if (source.site !== meta.site || (await call("user")) !== meta.user)
		fail("Wrong ERPNext account.");
	check();
	const setup = await call("opening", { native: 1 });
	if (!setup?.csrf_token) throw Error("Invalid ERPNext session.");
	const csrf = setup.csrf_token;
	for (let pass = 0; pass < 4; pass++) {
		const { assignment: a } = await store.inventory();
		if (!hasWork(a)) return { state: "ready" };
		const closed = !!a.queue?.length,
			item = closed ? a.queue[0] : a;
		const target = { ...current, meta: scoped(meta, item) };
		if (item.scope !== scopeOf(target.meta))
			fail("Wrong queued shift scope.");
		check();
		if (item.start) {
			const result = await call(
				"openShift",
				{
					marker: item.marker,
					terminal: item.terminal,
					device: item.device,
					pos_profile: meta.profile.name,
					balances: item.balances,
					offline: item.start,
				},
				csrf,
			);
			if (
				result.register !== item.marker ||
				result.pos_opening_shift?.name !== item.opening ||
				result.pos_opening_shift.user !== meta.user ||
				result.pos_opening_shift.pos_profile !== meta.profile.name
			)
				fail("Opening acknowledgement mismatch.");
			await update(store, item, closed, false, check);
			continue;
		}
		if (item.cashQueue?.length) {
			const cashMovement = await replayCash({
				item,
				meta,
				call,
				csrf,
				check,
			});
			await update(store, item, closed, false, check, {
				cashQueue: [],
				cashMovement,
			});
			continue;
		}
		for (const user of item.cashiers) {
			check();
			const result = await runner(
				target,
				item,
				user,
			)("online_resume", retry);
			if (result.state !== "ready") return result;
			const reg = await read(target, user);
			const pending = reg.sales.filter(
				(s) => s.own && s.journal.state !== "submitted",
			);
			const review = pending.find((s) => s.journal.state === "review");
			if (review)
				return {
					state: "review",
					request: review.invoice.posa_client_request_id,
					opening: item.opening,
				};
			if (pending.length || reg.cart?.shifts?.pending?.length)
				return { state: "waiting" };
		}
		check();
		const reply = await call(
			"syncClose",
			{
				marker: item.marker,
				terminal: item.terminal,
				opening: item.opening,
				offline: item.end,
				counted: item.counted,
			},
			csrf,
		);
		if (
			!reply?.finished ||
			reply.marker !== item.marker ||
			reply.opening !== item.opening
		)
			fail("Closing acknowledgement mismatch.");
		await update(store, item, true, true, check);
	}
	return {
		state: hasWork((await store.inventory()).assignment)
			? "waiting"
			: "ready",
	};
}

async function update(store, item, closed, remove, check, patch = {}) {
	const { assignment: a, revision } = await store.inventory();
	check();
	const current = closed ? a.queue[0] : a;
	if (current.marker !== item.marker || current.scope !== item.scope)
		fail("Device shift changed.");
	if (
		patch.cashQueue &&
		JSON.stringify(current.cashQueue) !== JSON.stringify(item.cashQueue)
	)
		fail("Cash queue changed.");
	const advanced = { ...current, start: null, ...patch };
	const next = closed
		? {
				...a,
				queue: remove
					? a.queue.slice(1)
					: [advanced, ...a.queue.slice(1)],
			}
		: advanced;
	if (patch.cashQueue) {
		const funded = item.cashQueue
			.filter((row) => row.operation !== "post")
			.map(({ operation, amount, code, expiry }) => ({
				operation,
				amount,
				code,
				expiry,
				confirmed: Date.now(),
			}));
		if (funded.length)
			next.giftHistory = [...(a.giftHistory || []), ...funded];
	}
	if (next.state === "idle" && !next.queue.length) next.state = "web";
	await store.mark(revision, next);
}
