export { nextAttempt } from "./grant.mjs";
export function agePolicy(profile) {
	const hours = Number(profile?.posa_offline_cache_max_age_hours);
	return {
		maxHours: hours > 0 ? hours : 24,
		strict: profile?.posa_offline_stale_cache_action === "Block",
	};
}
export function policy(meta, guard, now, expires = Infinity) {
	if (guard.revoked)
		throw Error("Authorization changed. Prepare the terminal online.");
	if (
		!Number.isFinite(meta.started) ||
		!Number.isFinite(meta.prepared) ||
		meta.prepared < meta.started ||
		now < meta.prepared ||
		now < (guard.last || 0)
	)
		throw Error("Check the terminal clock and sync again.");
	if (now >= expires) throw Error("Access expired. Sign in again.");
	const { maxHours, strict } = agePolicy(meta.profile);
	const stale = now - meta.started > maxHours * 3600000;
	if (stale && strict) throw Error("The profile requires a fresh sync.");
	return { stale, maxHours };
}
