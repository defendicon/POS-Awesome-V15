// Shared across native hosts. Never expose the writer credential to the renderer.
const fail = (reason) => {
	throw Error("Handover: " + reason);
};
export const scopeOf = ({ site, user, profile: p, opening }) =>
	JSON.stringify([site, user, p.name, p.company, p.warehouse, opening]);
export function compatible(inventory, old, next) {
	const marker = inventory.assignment;
	const target = scopeOf(next);
	if (marker && marker.state !== "web" && marker.scope !== target)
		fail(
			marker.independent
				? "Finish the original device register first."
				: "Return the original opening to web mode first.",
		);
	if (
		(inventory.pending || inventory.drafts) &&
		(!old || scopeOf(old) !== target)
	)
		fail(
			"Resolve pending invoices and saved carts in the original opening first.",
		);
}
export function validatePreflight(report) {
	if (
		!report ||
		report.hasCart !== false ||
		[
			"pendingInvoices",
			"pendingOtherWrites",
			"savedCarts",
			"submissionIntents",
		].some((k) => report[k] !== 0)
	)
		fail("Resolve all carts, journals and unsynced work before transfer.");
}
// Persist only an explicit closure for this exact till. Network errors and
// another user's opening must never disable offline billing.
export async function checkClosure(store, meta, inventory, owner, check) {
	const a = inventory.assignment;
	if (!a?.independent || a.state !== "native" || a.scope !== scopeOf(meta))
		return false;
	if (a.serverClosed) return true;
	if (
		owner?.state !== "Closed" ||
		!a.marker ||
		owner.marker !== a.marker ||
		owner.user !== meta.user ||
		owner.profile !== meta.profile.name ||
		owner.opening !== meta.opening
	)
		return false;
	check();
	await store.mark(inventory.revision, { ...a, serverClosed: true });
	return true;
}

// Only the non-secret session marker may appear in a status URL.
export function ownerStatus(call, assignment) {
	return assignment?.independent
		? call("handover", { register: assignment.marker })
		: call("handover");
}

// Only an interactive login may replace a stale writer. Never move queued work
// to a different credential, even when the new owner has the same profile.
export function recoveryCandidate(context, old) {
	return (
		context.independent &&
		!context.register &&
		!old?.dedicated &&
		!old?.local &&
		old?.scope === scopeOf(context) &&
		!!old.marker &&
		(old.state === "native" ||
			(old.state === "arming" && old.recovering === true))
	);
}
export function requireEmptyRegister(inventory) {
	const old = inventory.assignment;
	if (
		["pending", "drafts", "reports", "activeShifts", "openCarts"].some(
			(key) => inventory[key] !== 0,
		) ||
		old.start ||
		old.cashPending ||
		old.cashQueue?.length ||
		old.queue?.length
	)
		fail("Reconcile pending work, carts and cashier shifts before register recovery.");
}

export function needsRecovery(context, inventory, remote) {
	const old = inventory.assignment;
	if (!recoveryCandidate(context, old)) return false;
	if (
		remote.user !== context.user ||
		remote.profile !== context.profile.name ||
		remote.opening !== context.opening ||
		!remote.csrf_token
	)
		fail("Server opening or profile changed.");
	const retry = old.state === "arming";
	if (remote.state === "Native" && remote.marker === old.marker && !retry)
		return false;
	if (
		remote.state !== "Web" &&
		!(retry && remote.state === "Native" && remote.marker === old.marker) &&
		!(
			old.independent &&
			!retry &&
			["Finished", "Retired"].includes(remote.state) &&
			remote.marker === old.marker
		)
	)
		fail("Check the existing register owner before reconnecting.");
	requireEmptyRegister(inventory);
	return true;
}

export async function recoverRegister(options, inventory, remote) {
	options.check();
	if (!needsRecovery(options.context, inventory, remote)) return false;
	const old = inventory.assignment;
	// Keep the original device ID. A replacement session gets both a new
	// marker and a new secret. Retry an interrupted registration in place.
	await deviceRegister(
		{ ...options, activate: true, recovering: true },
		old.state === "arming"
			? inventory
			: {
					...inventory,
					assignment: { state: "web", device: old.device },
				},
	);
	options.check();
	return true;
}

async function deviceRegister(
	{
		store,
		context,
		call,
		activate,
		check,
		generate,
		now,
		reconciliation,
		recovering = false,
	},
	inventory,
) {
	const { assignment: old, revision, pending, drafts } = inventory;
	const scope = scopeOf(context);
	const resume = old && old.state !== "web";
	if (resume && old.scope !== scope)
		fail("Finish the previous register first.");
	if ((pending || drafts) && !(activate && resume))
		fail("Sync pending work, clear carts and close local shifts first.");
	if (!activate && !resume) fail("No register to finish.");
	if (activate && old?.state === "releasing")
		fail("Retry finishing this register first.");
	const remote = await ownerStatus(call, resume ? old : null);
	check();
	if (
		remote.opening !== context.opening ||
		remote.user !== context.user ||
		remote.profile !== context.profile.name ||
		!remote.csrf_token
	)
		fail("Server opening or profile changed.");
	if (remote.state === "Ready")
		fail("Cancel the previous web transfer in Safe Refresh first.");
	if (remote.state === "Native" && (!resume || remote.marker !== old.marker))
		fail(
			"An older exclusive till still owns this opening. Upgrade that till first.",
		);
	if (remote.state === "Retired" || (activate && remote.state === "Finished"))
		fail("Register retired. Keep the database for reconciliation.");
	if (resume && old.state === "native" && remote.state !== "Native")
		fail("Register unavailable. Keep the database for reconciliation.");
	const backup =
		recovering && old.recovering ? old.backup : await store.backup();
	check();
	const assignment = {
		...(resume && activate && old.dedicated ? old : {}),
		scope,
		// A locally opened register may finish before the first catalog refresh.
		...(resume && old.local && !activate
			? { local: true, opening: old.opening, balances: old.balances }
			: {}),
		independent: true,
		...(recovering ? { recovering: true } : {}),
		...(context.register
			? { dedicated: true, site: context.site, user: context.user }
			: {}),
		device: old?.device || generate(),
		terminal: resume ? old.terminal : generate(),
		marker: resume ? old.marker : generate(),
		at: now(),
		backup,
		state: activate ? "arming" : "releasing",
	};
	// The encrypted intent survives a lost registration or finish response.
	await store.mark(revision, assignment);
	check();
	const reply = await call(
		"changeWriter",
		{
			action: activate ? "register" : "finish",
			opening: context.opening,
			terminal: assignment.terminal,
			marker: assignment.marker,
			report: { device: assignment.device, ...reconciliation },
		},
		remote.csrf_token,
	);
	check();
	if (
		reply.opening !== context.opening ||
		reply.marker !== assignment.marker ||
		reply.state !== (activate ? "Native" : "Web")
	)
		fail("Unconfirmed device register. Retry online.");
	const confirmed = {
		...assignment,
		...(!activate && assignment.dedicated ? { rewardsReleased: true } : {}),
	};
	delete confirmed.recovering;
	await store.mark(revision + 1, {
		...confirmed,
		state: activate ? "native" : "web",
		terminal: activate ? assignment.terminal : "",
	});
	return backup;
}

export async function transfer({
	store,
	context,
	call,
	activate,
	direct = false,
	reconciliation,
	check,
	generate,
	now,
}) {
	const inventory = await store.inventory();
	if (
		inventory.assignment?.independent &&
		!context.independent &&
		inventory.assignment.state !== "web"
	)
		fail("This server must support device registers.");
	if (context.independent && (activate || inventory.assignment?.independent))
		return deviceRegister(
			{
				store,
				context,
				call,
				activate,
				check,
				generate,
				now,
				reconciliation,
			},
			inventory,
		);
	const { assignment: old, revision, pending, drafts } = inventory;
	const scope = scopeOf(context);
	if (pending || drafts)
		fail("Finish or reconcile all pending invoices and carts first.");
	if (old && old.state !== "web" && old.scope !== scope)
		fail("Opening does not match the original terminal.");
	const remote = await call("handover");
	check();
	if (
		remote.opening !== context.opening ||
		remote.user !== context.user ||
		remote.profile !== context.profile.name ||
		!remote.csrf_token
	)
		fail("Server opening or profile changed.");
	const resume = old && old.scope === scope && old.state !== "web";
	const start =
		activate &&
		direct &&
		remote.state === "Web" &&
		(!resume || old.state === "arming");
	if (start) {
		remote.marker = generate();
	} else if (activate) {
		if (
			!remote.marker ||
			!(
				remote.state === "Ready" ||
				(resume &&
					old.state !== "releasing" &&
					remote.state === "Native" &&
					remote.marker === old.marker)
			)
		)
			fail(
				"Use Safe Refresh on the original web till to prepare this opening first.",
			);
	} else if (
		!resume ||
		old.marker !== remote.marker ||
		!["Native", "Web"].includes(remote.state)
	)
		fail("Check server ownership before rollback.");
	const backup = await store.backup();
	check();
	const assignment = {
		scope,
		marker: remote.marker,
		terminal: resume ? old.terminal : generate(),
		at: now(),
		backup,
		state: activate ? "arming" : "releasing",
	};
	// Persist a non-selling intent before the server transition. Retrying reuses the same key.
	await store.mark(revision, assignment);
	check();
	const reply = await call(
		"changeWriter",
		{
			action: start ? "start" : activate ? "activate" : "release",
			...(start ? { report: { web_closed: true } } : {}),
			opening: context.opening,
			marker: assignment.marker,
			terminal: assignment.terminal,
		},
		remote.csrf_token,
	);
	if (
		reply.marker !== assignment.marker ||
		reply.opening !== context.opening ||
		reply.state !== (activate ? "Native" : "Web")
	)
		fail("Unconfirmed transfer. Retry online.");
	check();
	await store.mark(revision + 1, {
		...assignment,
		state: activate ? "native" : "web",
		terminal: activate ? assignment.terminal : "",
	});
	return backup;
}
