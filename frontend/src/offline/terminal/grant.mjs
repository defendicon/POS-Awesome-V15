const bytes = (value) =>
	Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

export function verifyGrant(token, profile, user, sessionUser) {
	const claims = JSON.parse(
		new TextDecoder().decode(
			bytes(
				(token.split(".")[0] || "")
					.replace(/-/g, "+")
					.replace(/_/g, "/"),
			),
		),
	);
	if (
		!Number.isFinite(claims.issued_at) ||
		!Number.isFinite(claims.expires_at) ||
		claims.cashier !== user ||
		claims.pos_profile !== profile ||
		claims.session_user !== sessionUser ||
		claims.expires_at * 1000 <= Date.now() ||
		claims.issued_at * 1000 > Date.now()
	) {
		throw new Error(
			"Offline cashier access is expired or belongs to another session. Verify the cashier PIN again.",
		);
	}
	return claims;
}

export async function openGrant(access, pin, profile, user, sessionUser) {
	if (access.iterations !== 600_000)
		throw Error("Unsupported offline cashier cache. Refresh online.");
	const material = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(pin),
		"PBKDF2",
		false,
		["deriveKey"],
	);
	const key = await crypto.subtle.deriveKey(
		{
			name: "PBKDF2",
			hash: "SHA-256",
			salt: bytes(access.salt),
			iterations: access.iterations,
		},
		material,
		{ name: "AES-GCM", length: 256 },
		false,
		["decrypt"],
	);
	const plaintext = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: bytes(access.iv) },
		key,
		bytes(access.ciphertext),
	);
	const token = new TextDecoder().decode(plaintext);
	verifyGrant(token, profile, user, sessionUser);
	return token;
}
export function nextAttempt(attempts, now) {
	const failures = Number(attempts.failures || 0) + 1;
	return {
		failures: failures >= 5 ? 0 : failures,
		locked_until: failures >= 5 ? now + 300000 : 0,
	};
}
