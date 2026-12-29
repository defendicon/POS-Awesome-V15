// Portal end-to-end: admin login -> customer/plan/subscription/key
// -> app activate/verify -> toggle modules -> revoke -> expiry and
// device binding. Runs the real HTTP server on an ephemeral port.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify, createPublicKey } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPortal, hashPassword } from "../server.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeyB64 = publicKey
	.export({ type: "spki", format: "der" })
	.toString("base64");
let base, server, cookie, csrf;

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "portal-test-"));
	({ server } = createPortal({
		dataFile: join(dir, "data.json"),
		privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
		adminPasswordHash: hashPassword("test-admin-password"),
		secret: "test-secret",
	}));
	await new Promise((resolve) => server.listen(0, resolve));
	base = "http://127.0.0.1:" + server.address().port;
});
after(() => server.close());

async function adminPost(path, fields) {
	const body = new URLSearchParams();
	for (const [name, value] of Object.entries(fields)) {
		if (Array.isArray(value)) value.forEach((v) => body.append(name, v));
		else body.set(name, value);
	}
	body.set("csrf", csrf);
	const res = await fetch(base + path, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded", cookie },
		body,
		redirect: "manual",
	});
	assert.equal(res.status, 303, path);
}
async function dashboard() {
	const res = await fetch(base + "/", { headers: { cookie } });
	assert.equal(res.status, 200);
	return res.text();
}
const api = async (path, body) => {
	const res = await fetch(base + path, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	return { status: res.status, body: await res.json() };
};
function verifyTokenSignature(token) {
	const [segment, signature] = token.split(".");
	const ok = verify(
		null,
		Buffer.from(segment),
		createPublicKey({
			key: Buffer.from(publicKeyB64, "base64"),
			format: "der",
			type: "spki",
		}),
		Buffer.from(signature, "base64url"),
	);
	assert.equal(ok, true, "token signature verifies with the public key");
	return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

test("admin login is required and password-checked", async () => {
	const anon = await fetch(base + "/", { redirect: "manual" });
	assert.equal(anon.status, 303);
	assert.match(anon.headers.get("location"), /\/admin\/login/);

	const wrong = await fetch(base + "/admin/login", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ password: "wrong-password" }),
	});
	assert.equal(wrong.status, 401);

	const login = await fetch(base + "/admin/login", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ password: "test-admin-password" }),
		redirect: "manual",
	});
	assert.equal(login.status, 303);
	cookie = login.headers.get("set-cookie").split(";")[0];
	const html = await dashboard();
	csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
	assert.ok(csrf);
});

test("create customer, plan, subscription, key; activate + verify", async () => {
	await adminPost("/admin/customers", {
		name: "Ali Traders",
		phone: "03011234567",
		email: "",
	});
	await adminPost("/admin/plans", {
		name: "Pro",
		priceNote: "Rs 2,000/month",
		modules: ["quotations", "inventory", "parties", "reports", "hr"],
	});
	let html = await dashboard();
	const customerId = html.match(/<option value="([a-f0-9]+)">Ali Traders/)[1];
	const planId = html.match(/<option value="([a-f0-9]+)">Pro/)[1];
	await adminPost("/admin/subscriptions", {
		customerId,
		planId,
		expiry: "2027-12-31",
		maxDevices: "1",
	});
	html = await dashboard();
	const subscriptionId = html.match(
		/action="\/admin\/subscriptions\/([a-f0-9]+)\/update"/,
	)[1];
	await adminPost("/admin/keys", { subscriptionId });
	html = await dashboard();
	const key = html.match(/class="key">([A-Z2-9-]{19})</)[1];

	// Unknown key, then real activation with device binding.
	assert.equal((await api("/api/activate", { key: "XXXX-XXXX-XXXX-XXXX" })).status, 404);
	const activated = await api("/api/activate", { key, deviceId: "pc-1" });
	assert.equal(activated.status, 200);
	assert.equal(activated.body.status, "active");
	assert.equal(activated.body.plan, "Pro");
	assert.equal(activated.body.customer, "Ali Traders");
	const payload = verifyTokenSignature(activated.body.token);
	assert.ok(payload.modules.includes("inventory"));
	assert.ok(payload.modules.includes("billing"), "core modules always included");
	assert.ok(!payload.modules.includes("accounting"));
	assert.ok(payload.expiry > Date.now());

	// Second device refused (maxDevices = 1).
	const other = await api("/api/activate", { key, deviceId: "pc-2" });
	assert.equal(other.status, 409);

	// Verify by key and by token both return a fresh signed token.
	const verified = await api("/api/verify", { key, deviceId: "pc-1" });
	assert.equal(verified.body.status, "active");
	verifyTokenSignature(verified.body.token);
	const byToken = await api("/api/verify", { token: activated.body.token });
	assert.equal(byToken.body.status, "active");

	// Toggle HR off + Accounting on: next verify reflects it.
	await adminPost("/admin/subscriptions/" + subscriptionId + "/update", {
		modules: ["quotations", "inventory", "parties", "reports", "accounting"],
		expiry: "2027-12-31",
		maxDevices: "1",
	});
	const toggled = await api("/api/verify", { key, deviceId: "pc-1" });
	const toggledPayload = verifyTokenSignature(toggled.body.token);
	assert.ok(!toggledPayload.modules.includes("hr"));
	assert.ok(toggledPayload.modules.includes("accounting"));

	// Tampered token fails signature verification (app side rejects).
	const [segment, signature] = toggled.body.token.split(".");
	const forged =
		Buffer.from(
			JSON.stringify({ ...toggledPayload, modules: ["hr"] }),
		).toString("base64url") +
		"." +
		signature;
	const [forgedSegment, forgedSig] = forged.split(".");
	assert.equal(
		verify(
			null,
			Buffer.from(forgedSegment),
			createPublicKey({
				key: Buffer.from(publicKeyB64, "base64"),
				format: "der",
				type: "spki",
			}),
			Buffer.from(forgedSig, "base64url"),
		),
		false,
	);
	assert.ok(segment);

	// Reset devices lets the second PC activate.
	await adminPost(
		"/admin/subscriptions/" + subscriptionId + "/reset-devices",
		{},
	);
	assert.equal(
		(await api("/api/activate", { key, deviceId: "pc-2" })).body.status,
		"active",
	);

	// Revoke the key: verify and activate both report revoked.
	html = await dashboard();
	const keyId = html.match(/action="\/admin\/keys\/([a-f0-9]+)\/revoke"/)[1];
	await adminPost("/admin/keys/" + keyId + "/revoke", {});
	assert.equal((await api("/api/verify", { key })).body.status, "revoked");
	assert.equal(
		(await api("/api/activate", { key, deviceId: "pc-2" })).body.status,
		"revoked",
	);
	await adminPost("/admin/keys/" + keyId + "/restore", {});
	assert.equal((await api("/api/verify", { key })).body.status, "active");

	// Expire the subscription: verify reports expired.
	await adminPost("/admin/subscriptions/" + subscriptionId + "/update", {
		modules: ["inventory"],
		expiry: "2020-01-01",
		maxDevices: "1",
	});
	assert.equal((await api("/api/verify", { key })).body.status, "expired");

	// CSRF: admin POST without the token is refused.
	const noCsrf = await fetch(base + "/admin/customers", {
		method: "POST",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			cookie,
		},
		body: new URLSearchParams({ name: "Forged" }),
		redirect: "manual",
	});
	assert.equal(noCsrf.status, 403);
});
