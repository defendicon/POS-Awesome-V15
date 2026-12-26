const { BrowserWindow, session, safeStorage, app } = require("electron");
const { createHash } = require("node:crypto");
const { siteOrigin, transport } = require("./transport.cjs");

const fs = require("node:fs/promises");
const path = require("node:path");
const savedFile = (isolated = false) =>
	path.join(app.getPath("userData"), isolated ? "standalone-session.bin" : "pos-session.bin");
async function forget() {
	await fs.rm(savedFile(), { force: true });
	await fs.rm(savedFile() + ".tmp", { force: true });
}

async function readSession(isolated = false) {
	let saved;
	try {
		const bytes = await fs.readFile(savedFile(isolated));
		saved = JSON.parse((await safeStorage.decryptStringAsync(bytes)).result);
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw Error("Windows protected session unavailable. Sign in again.");
	}
	return saved;
}

async function login(parent, input, resumeUser, signal, isolated = false) {
	const site = siteOrigin(input);
	const id = createHash("sha256").update(site).digest("hex");
	// Silent delivery uses an in-memory cookie jar, separate from login and print.
	if (signal && !resumeUser) throw Error("Invalid background account.");
	const partition = session.fromPartition(
		isolated
			? (signal ? "standalone-sync-" : "standalone-login-") + id
			: (signal ? "pos-sync-" : "persist:pos-erp-") + id,
		{
			cache: false,
		},
	);
	await partition.clearStorageData();
	partition.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
	partition.setPermissionCheckHandler(() => false);
	partition.webRequest.onBeforeRequest((request, callback) => {
		const url = new URL(request.url);
		callback({
			cancel: url.origin !== site && !["data:", "blob:"].includes(url.protocol),
		});
	});
	const request = transport(site, (url, opts) =>
		partition.fetch(url, signal ? { ...opts, signal: AbortSignal.any([opts.signal, signal]) } : opts),
	);
	let namespace;
	async function call(op, ...args) {
		const response = await request(op, ...args);
		if ((op === "opening" || op === "openShift") && response?.realtime_site)
			namespace = response.realtime_site;
		return response;
	}
	const previews = new Set();
	async function official({ erp, printFormat, letterHead, invoice }) {
		const url = new URL("/printview", site);
		const doctype = invoice.doctype;
		if (!["Sales Invoice", "POS Invoice"].includes(doctype)) throw Error("Invalid invoice type.");
		url.searchParams.set("doctype", doctype);
		url.searchParams.set("name", erp);
		if (printFormat) url.searchParams.set("format", printFormat);
		if (letterHead) url.searchParams.set("letterhead", letterHead);
		const preview = new BrowserWindow({
			parent,
			show: false,
			webPreferences: {
				session: partition,
				sandbox: true,
				nodeIntegration: false,
				contextIsolation: true,
			},
		});
		previews.add(preview);
		preview.once("closed", () => previews.delete(preview));
		preview.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		preview.webContents.on("will-navigate", (e) => e.preventDefault());
		try {
			await preview.loadURL(url.href);
			const loaded = new URL(preview.webContents.getURL());
			if (
				loaded.origin !== site ||
				loaded.pathname !== "/printview" ||
				loaded.searchParams.get("doctype") !== doctype ||
				loaded.searchParams.get("name") !== erp
			)
				throw Error("Sign in again to print.");
			preview.show();
			preview.webContents.print({ silent: false }, (ok, reason) => {
				if (!ok) console.warn("Official print incomplete", reason);
			});
		} catch (error) {
			if (!preview.isDestroyed()) preview.destroy();
			throw error;
		}
	}
	const clear = async () => {
		for (const preview of previews) preview.destroy();
		await partition.clearStorageData();
		await partition.clearCache();
		await partition.closeAllConnections();
	};
	async function remember(user, scope, check = () => {}) {
		const [sid] = await partition.cookies.get({ url: site, name: "sid" });
		if (!sid?.value || sid.value === "Guest") throw Error("Invalid ERPNext session.");
		const expires = Math.min((sid.expirationDate || Infinity) * 1000, Date.now() + 30 * 86400000);
		const cipher = await safeStorage.encryptStringAsync(
			JSON.stringify({
				site,
				user,
				expires,
				namespace,
				value: sid.value,
				...(isolated ? { scope } : {}),
			}),
		);
		const file = savedFile(isolated);
		await fs.writeFile(file + ".tmp", cipher);
		check();
		require("node:fs").renameSync(file + ".tmp", file);
	}
	const handle = { site, call, clear, official, remember };
	try {
		if (resumeUser) {
			const saved = await readSession(isolated);
			if (!saved) return null;
			if (
				saved.site !== site ||
				saved.user !== resumeUser ||
				!saved.value ||
				!Number.isFinite(saved.expires) ||
				saved.expires <= Date.now()
			)
				return null;
			await partition.cookies.set({
				url: site,
				name: "sid",
				value: saved.value,
				secure: true,
				httpOnly: true,
				path: "/",
			});
			return signal ? { site, call, clear } : handle;
		}
		const win = new BrowserWindow({
			parent,
			modal: true,
			width: 840,
			height: 760,
			autoHideMenuBar: true,
			webPreferences: {
				session: partition,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
			},
		});
		win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		win.webContents.on("will-navigate", (event, url) => {
			if (new URL(url).origin !== site) event.preventDefault();
		});

		await new Promise((resolve, reject) => {
			let finished = false,
				checking = false;
			function end(error) {
				if (finished) return;
				finished = true;
				clearInterval(timer);
				clearTimeout(timeout);
				if (!win.isDestroyed()) win.destroy();
				if (error) reject(error);
				else resolve();
			}
			const timer = setInterval(async () => {
				if (finished || checking) return;
				checking = true;
				try {
					const cookies = await partition.cookies.get({
						url: site,
						name: "sid",
					});
					if (cookies.some((c) => c.value && c.value !== "Guest") && (await call("user")))
						end();
				} catch (error) {
					if (!finished) end(error);
				} finally {
					checking = false;
				}
			}, 1250);
			const timeout = setTimeout(() => end(Error("Login timed out.")), 300000);
			win.once("closed", () => end(Error("Login cancelled.")));
			win.loadURL(site + "/login").catch((error) => {
				if (error.code !== "ERR_ABORTED")
					end(
						Error(
							"Cannot open the ERPNext login page. Check the address and HTTPS certificate.",
						),
					);
			});
		});
		return handle;
	} catch (error) {
		await clear();
		throw error;
	}
}
module.exports = {
	hasLocalSession: () => require("node:fs").existsSync(savedFile(true)),
	async forgetLocal() {
		await fs.rm(savedFile(true), { force: true });
		await fs.rm(savedFile(true) + ".tmp", { force: true });
	},
	readSession,
	login,
	forget,
	hasSession: () => require("node:fs").existsSync(savedFile()),
};
