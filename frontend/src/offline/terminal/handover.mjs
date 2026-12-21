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
		fail("Return the original opening to web mode first.");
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
export async function transfer({
	store,
	context,
	call,
	activate,
	direct = false,
	check,
	generate,
	now,
}) {
	const inventory = await store.inventory();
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
