import { kindModules, permissionModules } from "./permissions.mjs";

// Subscription licensing (Phase 4F). The portal (portal/ in this repo)
// holds an Ed25519 private key and signs a small token:
//   base64url(payloadJson) + "." + base64url(signature)
//   payload = { v: 1, customer, plan, modules: [moduleId...],
//               expiry: epochMs, issuedAt: epochMs, keyId }
// The signature covers the payload segment bytes exactly as sent.
//
// This module is pure and host-independent (no native imports, so the
// renderer bundle and the platform boundary stay clean). Signature
// verification itself is injected by the host, exactly like PIN
// hashing: the desktop host passes a verifier backed by the platform
// crypto library, tests pass the same shape. verifyImpl signature:
//   (messageBytes: Uint8Array, signature: Uint8Array,
//    publicKeyBase64Spki: string) => boolean
//
// Default state is trial with full access: existing stores keep every
// module until a license is activated. Once activated, entitlements
// gate modules like the disabledModules toggles, except Overview,
// Billing and Settings are always on so billing is never blocked and
// no data is ever held hostage. Offline grace: 14 days from the last
// successful portal verification; after that (or on expiry/revoke)
// the store degrades to the core modules until it verifies again.

// Ed25519 public key (SPKI DER, base64) matching the portal's private
// key. This shipped value is a placeholder whose private half was
// discarded: before selling subscriptions, generate a real keypair
// with portal/scripts/keygen.mjs, keep the private key on the portal
// server only, paste the printed public key here and rebuild the app.
export const LICENSE_PUBLIC_KEY =
	"MCowBQYDK2VwAyEASGm4cYIIO4XLwRSO6hqW/0jotv9OtJzq7AIg6bUH9zY=";

export const coreModules = ["overview", "billing", "settings"];
export const GRACE_DAYS = 14;
const DAY = 86400000;

const b64urlToBytes = (segment) => {
	const b64 = segment.replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
};

// Decode + shape-check a token without trusting it. Returns
// { payload, segment, signature } or null for anything malformed.
export function decodeToken(token) {
	if (typeof token !== "string" || token.length > 4000) return null;
	const parts = token.split(".");
	if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
	let payload, signature;
	try {
		payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
		signature = b64urlToBytes(parts[1]);
	} catch {
		return null;
	}
	if (!payload || typeof payload !== "object" || payload.v !== 1) return null;
	if (typeof payload.plan !== "string" || !payload.plan) return null;
	if (typeof payload.customer !== "string") return null;
	if (!Number.isFinite(payload.expiry) || !Number.isFinite(payload.issuedAt))
		return null;
	if (!Array.isArray(payload.modules)) return null;
	const modules = permissionModules.filter((id) =>
		payload.modules.includes(id),
	);
	return {
		payload: { ...payload, modules },
		segment: parts[0],
		signature,
	};
}

// Verify the signature with the injected host verifier. Returns the
// trusted payload, or null when malformed, tampered or unverifiable.
export function verifyToken(token, verifyImpl, publicKey = LICENSE_PUBLIC_KEY) {
	const decoded = decodeToken(token);
	if (!decoded || typeof verifyImpl !== "function") return null;
	let ok = false;
	try {
		ok =
			verifyImpl(
				new TextEncoder().encode(decoded.segment),
				decoded.signature,
				publicKey,
			) === true;
	} catch {
		ok = false;
	}
	return ok ? decoded.payload : null;
}

// Resolve the effective license from whitelisted settings. When a
// verifyImpl is supplied the stored token is re-verified on every
// call, so a forged token in a restored backup never unlocks modules.
// Without one (display-only contexts) the payload is decoded as-is;
// the desktop host always supplies the verifier.
export function licenseState(
	settings = {},
	now = Date.now(),
	verifyImpl,
	publicKey,
) {
	const trial = {
		status: "trial",
		plan: "Trial",
		customer: "",
		expiry: "",
		modules: [...permissionModules],
		entitledModules: [...permissionModules],
		lastVerifiedAt: "",
		graceEndsAt: "",
		graceDaysLeft: null,
		daysToExpiry: null,
	};
	if (!settings.licenseToken) return trial;
	const payload = verifyImpl
		? verifyToken(settings.licenseToken, verifyImpl, publicKey)
		: decodeToken(settings.licenseToken)?.payload;
	const lastVerifiedAt = settings.licenseLastVerifiedAt || "";
	const lastVerified = Date.parse(lastVerifiedAt);
	const graceEnds = Number.isFinite(lastVerified)
		? lastVerified + GRACE_DAYS * DAY
		: 0;
	const base = {
		plan: payload?.plan || "",
		customer: payload?.customer || "",
		expiry: payload ? new Date(payload.expiry).toISOString() : "",
		entitledModules: payload ? [...payload.modules] : [],
		lastVerifiedAt,
		graceEndsAt: graceEnds ? new Date(graceEnds).toISOString() : "",
		graceDaysLeft: graceEnds
			? Math.max(0, Math.ceil((graceEnds - now) / DAY))
			: 0,
		daysToExpiry: payload ? Math.ceil((payload.expiry - now) / DAY) : null,
	};
	if (!payload)
		return { ...base, status: "invalid", modules: [...coreModules] };
	if (settings.licenseRevoked === true)
		return { ...base, status: "revoked", modules: [...coreModules] };
	if (payload.expiry <= now)
		return { ...base, status: "expired", modules: [...coreModules] };
	if (!graceEnds || now > graceEnds)
		return { ...base, status: "degraded", modules: [...coreModules] };
	return {
		...base,
		status: "active",
		modules: [...new Set([...coreModules, ...payload.modules])].filter(
			(id) => permissionModules.includes(id),
		),
	};
}

export function canUseModule(state, moduleId) {
	return coreModules.includes(moduleId) || state.modules.includes(moduleId);
}

// Logic-op gating for record kinds, reusing the permission matrix's
// kind -> module map: a save needs any one of the kind's modules to
// be entitled. Kinds with no module (none today) stay ungated here;
// the permission check still applies separately.
export function canSaveKindLicensed(state, kind) {
	const modules = kindModules[kind];
	if (!modules) return true;
	return modules.some((id) => canUseModule(state, id));
}
