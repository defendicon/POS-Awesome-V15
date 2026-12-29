// POS Awesome subscription portal: customers, plans, subscriptions
// and activation keys for the standalone POS, plus the two API calls
// the app makes (activate / verify). Node built-ins only — no
// dependencies to install or audit. State is one JSON file; back it
// up like any other small database.
//
// Security model:
// - The Ed25519 private key lives only here (env or file, never in
//   git). The app embeds the matching public key and verifies the
//   signed token offline; a stolen database cannot forge licenses.
// - Admin login is a scrypt password hash from the environment.
// - Activation keys are random, revocable, and bind to a device
//   (maxDevices per subscription, resettable by the admin).
import { createServer } from "node:http";
import {
	createHmac,
	randomBytes,
	scryptSync,
	sign,
	timingSafeEqual,
} from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Module ids must match frontend/src/offline/terminal/permissions.mjs
// (permissionModules) and the registry in frontend/src/platform/modules.ts.
export const MODULES = [
	["overview", "Overview"],
	["billing", "Billing"],
	["quotations", "Quotations"],
	["purchases", "Purchases"],
	["inventory", "Inventory"],
	["parties", "Parties"],
	["operations", "Operations"],
	["hr", "HR"],
	["reports", "Reports"],
	["accounting", "Accounting"],
	["shift", "Shift"],
	["erpnext", "ERPNext"],
	["settings", "Settings"],
	["staff", "Staff"],
];
const MODULE_IDS = MODULES.map(([id]) => id);
const CORE = ["overview", "billing", "settings"];

const esc = (value) =>
	String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
const id = () => randomBytes(8).toString("hex");
const nowIso = () => new Date().toISOString();

export function hashPassword(password) {
	const salt = randomBytes(16);
	const hash = scryptSync(password, salt, 64);
	return (
		"scrypt:" + salt.toString("base64") + ":" + hash.toString("base64")
	);
}
function checkPassword(password, stored) {
	const parts = String(stored || "").split(":");
	if (parts.length !== 3 || parts[0] !== "scrypt") return false;
	const expected = Buffer.from(parts[2], "base64");
	const actual = scryptSync(password, Buffer.from(parts[1], "base64"), 64);
	return (
		expected.length === actual.length && timingSafeEqual(expected, actual)
	);
}

function newActivationKey() {
	// Unambiguous alphabet (no 0/O/1/I) in XXXX-XXXX-XXXX-XXXX groups.
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	const bytes = randomBytes(16);
	const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
	return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join("")).join("-");
}

export function createPortal({
	dataFile,
	privateKeyPem,
	adminPasswordHash,
	secret,
} = {}) {
	if (!privateKeyPem)
		throw Error(
			"Portal private key missing: set PORTAL_PRIVATE_KEY or PORTAL_PRIVATE_KEY_FILE (see portal/README.md).",
		);
	if (!adminPasswordHash)
		throw Error(
			"Admin password hash missing: set PORTAL_ADMIN_PASSWORD_HASH (npm run hash-password).",
		);
	const sessionSecret =
		secret || createHmac("sha256", adminPasswordHash).update("portal").digest("hex");

	let db = { customers: [], plans: [], subscriptions: [], keys: [] };
	if (dataFile && existsSync(dataFile)) {
		db = { ...db, ...JSON.parse(readFileSync(dataFile, "utf8")) };
	}
	const save = () => {
		if (!dataFile) return;
		const tmp = dataFile + ".tmp";
		writeFileSync(tmp, JSON.stringify(db, null, 2));
		renameSync(tmp, dataFile);
	};

	// --- signed license token (format shared with license.mjs) ---
	function issueToken(subscription, key) {
		const customer = db.customers.find((c) => c.id === subscription.customerId);
		const plan = db.plans.find((p) => p.id === subscription.planId);
		const payload = {
			v: 1,
			customer: customer?.name || "",
			plan: plan?.name || "Subscription",
			modules: [...new Set([...CORE, ...subscription.modules])].filter(
				(m) => MODULE_IDS.includes(m),
			),
			expiry: Date.parse(subscription.expiry + "T23:59:59Z"),
			issuedAt: Date.now(),
			keyId: key.id,
		};
		const segment = Buffer.from(JSON.stringify(payload)).toString("base64url");
		const signature = sign(
			null,
			Buffer.from(segment),
			privateKeyPem,
		).toString("base64url");
		return { token: segment + "." + signature, payload };
	}

	function findKey(raw) {
		const wanted = String(raw || "").trim().toUpperCase();
		if (!wanted) return null;
		return db.keys.find((k) => k.key === wanted) || null;
	}
	// Shared activate/verify decision. Returns {status, http, ...}.
	function licenseFor(key, deviceId, { bind }) {
		if (!key)
			return { http: 404, body: { error: "Activation key not found." } };
		const subscription = db.subscriptions.find(
			(s) => s.id === key.subscriptionId,
		);
		if (!subscription)
			return { http: 404, body: { error: "Subscription not found." } };
		if (key.status === "revoked" || subscription.status === "revoked")
			return { http: 200, body: { status: "revoked" } };
		if (Date.parse(subscription.expiry + "T23:59:59Z") <= Date.now())
			return {
				http: 200,
				body: { status: "expired", expiry: subscription.expiry },
			};
		const device = String(deviceId || "").trim().slice(0, 80);
		if (device && !subscription.devices.includes(device)) {
			const max = subscription.maxDevices || 0;
			if (max > 0 && subscription.devices.length >= max)
				return {
					http: 409,
					body: {
						error:
							"This key is already activated on another device. Deactivate it there, or ask your provider to reset devices.",
					},
				};
			if (bind) subscription.devices.push(device);
		}
		const { token, payload } = issueToken(subscription, key);
		return {
			http: 200,
			body: {
				status: "active",
				token,
				plan: payload.plan,
				customer: payload.customer,
				modules: payload.modules,
				expiry: new Date(payload.expiry).toISOString(),
			},
		};
	}

	// --- admin session (signed cookie) + CSRF ---
	const hmac = (value) =>
		createHmac("sha256", sessionSecret).update(value).digest("base64url");
	function sessionCookie() {
		const payload = Buffer.from(
			JSON.stringify({ admin: true, exp: Date.now() + 12 * 3600000 }),
		).toString("base64url");
		return payload + "." + hmac(payload);
	}
	function sessionFrom(req) {
		const cookie = String(req.headers.cookie || "")
			.split(";")
			.map((part) => part.trim())
			.find((part) => part.startsWith("portal_session="));
		if (!cookie) return null;
		const value = cookie.slice("portal_session=".length);
		const [payload, signature] = value.split(".");
		if (!payload || signature !== hmac(payload)) return null;
		try {
			const parsed = JSON.parse(
				Buffer.from(payload, "base64url").toString("utf8"),
			);
			return parsed.admin && parsed.exp > Date.now() ? value : null;
		} catch {
			return null;
		}
	}
	const csrfFor = (session) => hmac("csrf:" + session);

	// --- tiny rate limit (per IP, in memory) ---
	const hits = new Map();
	function limited(ip, bucket, max, windowMs) {
		const key = bucket + ":" + ip;
		const now = Date.now();
		const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
		list.push(now);
		hits.set(key, list);
		return list.length > max;
	}

	// --- HTML ---
	const page = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · POS Awesome Portal</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;background:#f6f7f9;color:#17202a}
main{max-width:980px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:22px} h2{font-size:17px;margin-top:32px}
.card{background:#fff;border:1px solid #dde3ea;border-radius:12px;padding:16px;margin:12px 0}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #edf0f4;vertical-align:top}
input,select{padding:8px;border:1px solid #c4cedb;border-radius:8px;margin:2px 4px 2px 0}
button{background:#0f766e;color:#fff;border:0;border-radius:8px;padding:8px 14px;cursor:pointer}
button.ghost{background:#fff;color:#17202a;border:1px solid #c4cedb}
button.danger{background:#b91c1c}
label.chk{display:inline-block;margin:2px 10px 2px 0;font-size:14px}
.muted{color:#5b6b7c;font-size:13px}.key{font-family:ui-monospace,monospace;font-weight:600}
.row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
</style></head><body><main>${body}</main></body></html>`;

	function loginPage(error = "") {
		return page(
			"Sign in",
			`<h1>POS Awesome Portal</h1>
			<div class="card"><form method="post" action="/admin/login">
			${error ? `<p style="color:#b91c1c">${esc(error)}</p>` : ""}
			<label>Admin password <input type="password" name="password" required autofocus></label>
			<button>Sign in</button></form></div>`,
		);
	}

	function dashboard(session) {
		const csrf = csrfFor(session);
		const hidden = `<input type="hidden" name="csrf" value="${csrf}">`;
		const moduleChecks = (selected) =>
			MODULES.map(
				([mid, label]) =>
					`<label class="chk"><input type="checkbox" name="modules" value="${mid}" ${
						selected.includes(mid) || CORE.includes(mid) ? "checked" : ""
					} ${CORE.includes(mid) ? "disabled" : ""}> ${label}${
						CORE.includes(mid) ? " (always on)" : ""
					}</label>`,
			).join("");
		const customerName = (cid) =>
			db.customers.find((c) => c.id === cid)?.name || "?";
		const planName = (pid) => db.plans.find((p) => p.id === pid)?.name || "?";

		const subscriptions = db.subscriptions
			.map((sub) => {
				const keys = db.keys.filter((k) => k.subscriptionId === sub.id);
				return `<div class="card">
				<strong>${esc(customerName(sub.customerId))}</strong> · ${esc(planName(sub.planId))}
				· expires ${esc(sub.expiry)} · ${esc(sub.status)}
				· devices ${sub.devices.length}/${sub.maxDevices || "∞"}
				<form method="post" action="/admin/subscriptions/${sub.id}/update">
					${hidden}
					<div>${moduleChecks(sub.modules)}</div>
					<div class="row">
						<label>Expiry <input type="date" name="expiry" value="${esc(sub.expiry)}" required></label>
						<label>Max devices <input type="number" name="maxDevices" min="0" max="100" value="${sub.maxDevices ?? 1}" style="width:70px"></label>
						<button>Save subscription</button>
					</div>
				</form>
				<div class="row">
					<form method="post" action="/admin/keys">${hidden}
						<input type="hidden" name="subscriptionId" value="${sub.id}">
						<button class="ghost">Issue activation key</button></form>
					<form method="post" action="/admin/subscriptions/${sub.id}/reset-devices">${hidden}
						<button class="ghost">Reset devices</button></form>
					<form method="post" action="/admin/subscriptions/${sub.id}/${
						sub.status === "revoked" ? "restore" : "revoke"
					}">${hidden}<button class="${sub.status === "revoked" ? "ghost" : "danger"}">${
						sub.status === "revoked" ? "Restore subscription" : "Revoke subscription"
					}</button></form>
				</div>
				${
					keys.length
						? `<table><tr><th>Key</th><th>Status</th><th>Last activated</th><th>Last verified</th><th></th></tr>
					${keys
						.map(
							(k) => `<tr><td class="key">${esc(k.key)}</td><td>${esc(k.status)}</td>
						<td>${esc(k.lastActivatedAt || "—")}</td><td>${esc(k.lastVerifiedAt || "—")}</td>
						<td><form method="post" action="/admin/keys/${k.id}/${
							k.status === "revoked" ? "restore" : "revoke"
						}">${hidden}<button class="ghost">${
							k.status === "revoked" ? "Restore" : "Revoke"
						}</button></form></td></tr>`,
						)
						.join("")}</table>`
						: `<p class="muted">No keys yet — issue one and give it to the customer.</p>`
				}
			</div>`;
			})
			.join("");

		return page(
			"Subscriptions",
			`<div class="row" style="justify-content:space-between">
				<h1>POS Awesome Portal</h1>
				<form method="post" action="/admin/logout">${hidden}<button class="ghost">Sign out</button></form>
			</div>
			<p class="muted">${db.customers.length} customers · ${db.plans.length} plans ·
			${db.subscriptions.length} subscriptions · ${db.keys.length} keys.
			Overview, Billing and Settings are always on in the app; billing is never blocked.</p>

			<h2>Subscriptions</h2>
			${subscriptions || `<p class="muted">None yet. Add a customer and a plan below, then create a subscription.</p>`}
			<div class="card"><strong>New subscription</strong>
				<form method="post" action="/admin/subscriptions">${hidden}
					<select name="customerId" required>${db.customers
						.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`)
						.join("")}</select>
					<select name="planId" required>${db.plans
						.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`)
						.join("")}</select>
					<label>Expiry <input type="date" name="expiry" required></label>
					<label>Max devices <input type="number" name="maxDevices" min="0" max="100" value="1" style="width:70px"></label>
					<button>Create subscription</button>
					<p class="muted">Modules start from the plan; toggle them per subscription above any time — the app picks changes up on its next refresh (at unlock, or Settings → Subscription → Refresh).</p>
				</form></div>

			<h2>Customers</h2>
			<div class="card">
				<table><tr><th>Name</th><th>Phone</th><th>Email</th></tr>
				${db.customers
					.map(
						(c) =>
							`<tr><td>${esc(c.name)}</td><td>${esc(c.phone)}</td><td>${esc(c.email)}</td></tr>`,
					)
					.join("")}</table>
				<form method="post" action="/admin/customers" class="row">${hidden}
					<input name="name" placeholder="Customer / store name" required maxlength="120">
					<input name="phone" placeholder="Phone" maxlength="40">
					<input name="email" placeholder="Email" maxlength="120">
					<button>Add customer</button></form>
			</div>

			<h2>Plans</h2>
			${db.plans
				.map(
					(plan) => `<div class="card"><strong>${esc(plan.name)}</strong>
					<span class="muted">${esc(plan.priceNote || "")}</span>
					<div class="muted">${plan.modules
						.map((m) => MODULES.find(([mid]) => mid === m)?.[1] || m)
						.join(", ")}</div></div>`,
				)
				.join("")}
			<div class="card"><strong>New plan</strong>
				<form method="post" action="/admin/plans">${hidden}
					<div class="row"><input name="name" placeholder="Plan name (e.g. Pro)" required maxlength="60">
					<input name="priceNote" placeholder="Price note (e.g. Rs 2,000/month)" maxlength="80"></div>
					<div>${moduleChecks(MODULE_IDS)}</div>
					<button>Create plan</button></form></div>`,
		);
	}

	// --- request helpers ---
	const readBody = (req) =>
		new Promise((resolve, reject) => {
			const chunks = [];
			let size = 0;
			req.on("data", (chunk) => {
				size += chunk.length;
				if (size > 65536) reject(Error("Body too large"));
				else chunks.push(chunk);
			});
			req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
			req.on("error", reject);
		});
	const sendJson = (res, http, body) => {
		res.writeHead(http, {
			"Content-Type": "application/json",
			"Access-Control-Allow-Origin": "*",
		});
		res.end(JSON.stringify(body));
	};
	const sendHtml = (res, http, body) => {
		res.writeHead(http, { "Content-Type": "text/html; charset=utf-8" });
		res.end(body);
	};
	const redirect = (res, to) => {
		res.writeHead(303, { Location: to });
		res.end();
	};

	async function handle(req, res) {
		const url = new URL(req.url, "http://portal.local");
		const path = url.pathname;
		const ip = req.socket.remoteAddress || "?";

		if (req.method === "OPTIONS" && path.startsWith("/api/")) {
			res.writeHead(204, {
				"Access-Control-Allow-Origin": "*",
				"Access-Control-Allow-Methods": "POST, GET, OPTIONS",
				"Access-Control-Allow-Headers": "Content-Type",
			});
			return res.end();
		}
		if (path === "/api/health")
			return sendJson(res, 200, { ok: true, service: "pos-portal" });

		if (
			req.method === "POST" &&
			(path === "/api/activate" || path === "/api/verify")
		) {
			if (limited(ip, "api", 120, 60000))
				return sendJson(res, 429, { error: "Too many requests." });
			let body;
			try {
				body = JSON.parse((await readBody(req)) || "{}");
			} catch {
				return sendJson(res, 400, { error: "Invalid JSON." });
			}
			let key = findKey(body.key);
			if (!key && body.token) {
				// Verify by token: the keyId inside identifies the key.
				try {
					const payload = JSON.parse(
						Buffer.from(
							String(body.token).split(".")[0],
							"base64url",
						).toString("utf8"),
					);
					key = db.keys.find((k) => k.id === payload.keyId) || null;
				} catch {
					key = null;
				}
			}
			const result = licenseFor(key, body.deviceId, {
				bind: path === "/api/activate",
			});
			if (key && result.http === 200 && result.body.status === "active") {
				if (path === "/api/activate") key.lastActivatedAt = nowIso();
				else key.lastVerifiedAt = nowIso();
				save();
			}
			return sendJson(res, result.http, result.body);
		}

		// Admin area.
		if (path === "/admin/login" && req.method === "GET")
			return sendHtml(res, 200, loginPage());
		if (path === "/admin/login" && req.method === "POST") {
			if (limited(ip, "login", 10, 600000))
				return sendHtml(res, 429, loginPage("Too many attempts. Wait a few minutes."));
			const form = new URLSearchParams(await readBody(req));
			if (!checkPassword(form.get("password") || "", adminPasswordHash))
				return sendHtml(res, 401, loginPage("Wrong password."));
			const secure =
				process.env.PORTAL_COOKIE_SECURE === "1" ||
				req.headers["x-forwarded-proto"] === "https";
			res.writeHead(303, {
				Location: "/",
				"Set-Cookie":
					"portal_session=" +
					sessionCookie() +
					"; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200" +
					(secure ? "; Secure" : ""),
			});
			return res.end();
		}

		const session = sessionFrom(req);
		if (!session) return redirect(res, "/admin/login");
		if (path === "/" && req.method === "GET")
			return sendHtml(res, 200, dashboard(session));
		if (req.method !== "POST") {
			res.writeHead(404);
			return res.end("Not found");
		}
		const form = new URLSearchParams(await readBody(req));
		if (form.get("csrf") !== csrfFor(session)) {
			res.writeHead(403);
			return res.end("Bad CSRF token");
		}
		const modulesFromForm = () =>
			[...new Set(form.getAll("modules"))].filter((m) =>
				MODULE_IDS.includes(m),
			);
		const maxDevices = () => {
			const value = Number(form.get("maxDevices"));
			return Number.isInteger(value) && value >= 0 && value <= 100
				? value
				: 1;
		};

		if (path === "/admin/logout") {
			res.writeHead(303, {
				Location: "/admin/login",
				"Set-Cookie": "portal_session=; HttpOnly; Path=/; Max-Age=0",
			});
			return res.end();
		}
		if (path === "/admin/customers") {
			const name = String(form.get("name") || "").trim().slice(0, 120);
			if (name)
				db.customers.push({
					id: id(),
					name,
					phone: String(form.get("phone") || "").trim().slice(0, 40),
					email: String(form.get("email") || "").trim().slice(0, 120),
					createdAt: nowIso(),
				});
		} else if (path === "/admin/plans") {
			const name = String(form.get("name") || "").trim().slice(0, 60);
			if (name)
				db.plans.push({
					id: id(),
					name,
					priceNote: String(form.get("priceNote") || "")
						.trim()
						.slice(0, 80),
					modules: modulesFromForm(),
					createdAt: nowIso(),
				});
		} else if (path === "/admin/subscriptions") {
			const plan = db.plans.find((p) => p.id === form.get("planId"));
			const customer = db.customers.find(
				(c) => c.id === form.get("customerId"),
			);
			const expiry = String(form.get("expiry") || "");
			if (plan && customer && /^\d{4}-\d{2}-\d{2}$/.test(expiry))
				db.subscriptions.push({
					id: id(),
					customerId: customer.id,
					planId: plan.id,
					modules: [...plan.modules],
					expiry,
					status: "active",
					maxDevices: maxDevices(),
					devices: [],
					createdAt: nowIso(),
				});
		} else if (path === "/admin/keys") {
			const subscription = db.subscriptions.find(
				(s) => s.id === form.get("subscriptionId"),
			);
			if (subscription)
				db.keys.push({
					id: id(),
					key: newActivationKey(),
					subscriptionId: subscription.id,
					status: "active",
					createdAt: nowIso(),
					lastActivatedAt: "",
					lastVerifiedAt: "",
				});
		} else {
			const subMatch = path.match(
				/^\/admin\/subscriptions\/([a-f0-9]+)\/(update|revoke|restore|reset-devices)$/,
			);
			const keyMatch = path.match(
				/^\/admin\/keys\/([a-f0-9]+)\/(revoke|restore)$/,
			);
			if (subMatch) {
				const sub = db.subscriptions.find((s) => s.id === subMatch[1]);
				if (sub) {
					if (subMatch[2] === "update") {
						sub.modules = modulesFromForm();
						const expiry = String(form.get("expiry") || "");
						if (/^\d{4}-\d{2}-\d{2}$/.test(expiry)) sub.expiry = expiry;
						sub.maxDevices = maxDevices();
					} else if (subMatch[2] === "revoke") sub.status = "revoked";
					else if (subMatch[2] === "restore") sub.status = "active";
					else if (subMatch[2] === "reset-devices") sub.devices = [];
				}
			} else if (keyMatch) {
				const key = db.keys.find((k) => k.id === keyMatch[1]);
				if (key) key.status = keyMatch[2] === "revoke" ? "revoked" : "active";
			} else {
				res.writeHead(404);
				return res.end("Not found");
			}
		}
		save();
		return redirect(res, "/");
	}

	const server = createServer((req, res) => {
		handle(req, res).catch((error) => {
			console.error("portal error", error.message);
			if (!res.headersSent) res.writeHead(500);
			res.end("Server error");
		});
	});
	return { server, db: () => db };
}

// CLI entry: node portal/server.mjs (env documented in portal/README.md)
const isMain =
	process.argv[1] &&
	fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
	const here = dirname(fileURLToPath(import.meta.url));
	const privateKeyPem =
		(process.env.PORTAL_PRIVATE_KEY || "").replace(/\\n/g, "\n") ||
		(process.env.PORTAL_PRIVATE_KEY_FILE &&
		existsSync(process.env.PORTAL_PRIVATE_KEY_FILE)
			? readFileSync(process.env.PORTAL_PRIVATE_KEY_FILE, "utf8")
			: existsSync(join(here, "private-key.pem"))
				? readFileSync(join(here, "private-key.pem"), "utf8")
				: "");
	const { server } = createPortal({
		dataFile: process.env.PORTAL_DATA || join(here, "data.json"),
		privateKeyPem,
		adminPasswordHash: process.env.PORTAL_ADMIN_PASSWORD_HASH || "",
		secret: process.env.PORTAL_SECRET || "",
	});
	const port = Number(process.env.PORT) || 8787;
	server.listen(port, () =>
		console.log("POS portal listening on http://localhost:" + port),
	);
}
