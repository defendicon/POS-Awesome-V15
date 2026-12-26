import { openingContext } from "./prepare.mjs";
import { requireEmptyRegister, scopeOf } from "./handover.mjs";

// Persist the request identity before creating a server opening. A retry after
// a crashed host or lost response must discover the same opening.
export async function discoverShift(store, source, user, check) {
	const inv = await store.inventory?.();
	const old = inv?.assignment;
	const scoped = old?.dedicated && old.state !== "web";
	if (scoped && (old.site !== source.site || old.user !== user))
		throw Error("Sign in to the original device shift first.");
	const args = scoped
		? { native: 1, register: old.marker }
		: (!old || old.state === "web") && !inv?.pending && !inv?.drafts
			? { native: 1 }
			: {};
	const reply = await source.call("opening", args);
	check();
	if (Array.isArray(reply?.profiles)) {
		if (!inv || !reply.csrf_token)
			throw Error("Invalid shift setup response.");
		if (!reply.profiles.length)
			throw Error("Check the user's POS Profile assignments.");
		if (scoped && old.state === "native") {
			const proof = reply.recovery;
			const meta = (await store.active())?.meta;
			check();
			if (
				!old.independent || old.local || !old.device || !old.marker ||
				!meta || old.scope !== scopeOf(meta) || meta.register !== old.marker ||
				meta.site !== source.site || meta.user !== user ||
				proof?.marker !== old.marker || proof.user !== user ||
				!["Missing", "Finished", "Retired"].includes(proof.state) ||
				(proof.opening !== meta.opening &&
					!(proof.state === "Missing" && proof.opening === null))
			)
				throw Error("Check the original register and reconcile its opening before recovery.");
			requireEmptyRegister(inv);
			if (store.customers && (await store.customers.list()).length)
				throw Error("Sync pending customers before register recovery.");
			check();
			const profiles = reply.profiles.filter((p) =>
				p.name === meta.profile.name && p.company === meta.profile.company &&
				p.warehouse === meta.profile.warehouse && p.currency === meta.profile.currency);
			if (!profiles.length) throw Error("Check the original POS Profile assignment.");
			const backup = await store.backup();
			check();
			// Invalidate the old writer before offering a fresh opening. The
			// normal opening intent handles retries and generates new credentials.
			await store.mark(inv.revision, {
				state: "web", device: old.device, terminal: "", backup,
				rewardsReleased: true,
			});
			check();
			return { setup: { profiles, csrf: reply.csrf_token, user, recovered: true } };
		}
		if (scoped && old.state !== "opening") {
			if (
				reply.finished !== old.marker ||
				old.state !== "releasing" ||
				inv.pending ||
				inv.drafts
			)
				throw Error(
					"Check the original register before starting another shift.",
				);
			await store.mark(inv.revision, {
				state: "web",
				device: old.device,
				terminal: "",
			});
			check();
		}
		return {
			setup: { profiles: reply.profiles, csrf: reply.csrf_token, user },
		};
	}
	if (scoped && reply?.register !== old.marker)
		throw Error("Invalid device shift.");
	const target = openingContext(source.site, user, reply);
	if (scoped && old.state === "opening") {
		await store.mark(inv.revision, {
			...old,
			state: "arming",
			scope: scopeOf(target),
		});
		check();
	}
	return { target };
}

export async function openDeviceShift(
	store,
	source,
	setup,
	data,
	generate,
	check,
) {
	const profile = setup.profiles.find((p) => p.name === data?.profile);
	const {
		revision,
		assignment: old,
		pending,
		drafts,
	} = await store.inventory();
	if (
		!profile ||
		pending ||
		drafts ||
		(old && !["web", "opening"].includes(old.state))
	)
		throw Error("Check the selected profile and pending work.");
	const intent =
		old?.state === "opening"
			? old
			: {
					state: "opening",
					dedicated: true,
					independent: true,
					site: source.site,
					user: setup.user,
					device: old?.device || generate(),
					marker: generate(),
					terminal: generate(),
				};
	if (intent.user !== setup.user || intent.site !== source.site)
		throw Error("Sign in to the original device shift first.");
	const balances = Object.fromEntries(
		profile.modes.map((mode) => [mode, data.balances?.[mode]]),
	);
	if (
		!profile.modes.length ||
		Object.values(balances).some((n) => !Number.isFinite(n) || n < 0)
	)
		throw Error("Enter every opening amount.");
	check();
	await store.mark(revision, intent);
	check();
	const response = await source.call(
		"openShift",
		{
			marker: intent.marker,
			terminal: intent.terminal,
			device: intent.device,
			pos_profile: profile.name,
			balances,
		},
		setup.csrf,
	);
	check();
	const target = openingContext(source.site, setup.user, response);
	if (
		target.register !== intent.marker ||
		target.profile.name !== profile.name ||
		target.profile.company !== profile.company ||
		!target.independent
	)
		throw Error("Invalid device opening. Sign in again.");
	await store.mark(revision + 1, {
		...intent,
		scope: scopeOf(target),
		state: "arming",
	});
	check();
	return target;
}
