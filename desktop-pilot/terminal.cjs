const { ipcMain, safeStorage, app, shell } = require("electron");
const { join } = require("node:path");
const { vault } = require("./vault.cjs");
const { login, forget } = require("./auth.cjs");
const { authorize } = require("./boundary.cjs");
const { syncMonitor } = require("./terminal/syncStatus.mjs");
const { terminal } = require("./terminal/controller.mjs");

// On first Windows launch Chromium can acknowledge encryption several seconds
// before persisting the wrapped key. Never commit a new book during that gap.
async function waitForWindowsKey(check) {
	if (process.platform !== "win32") return;
	const { readFile } = require("node:fs/promises");
	const { setTimeout: delay } = require("node:timers/promises");
	const state = join(app.getPath("userData"), "Local State");
	for (let attempt = 0; attempt <= 100; attempt++) {
		check();
		try {
			const parsed = JSON.parse(await readFile(state, "utf8"));
			if (typeof parsed.os_crypt?.encrypted_key === "string" && parsed.os_crypt.encrypted_key)
				return;
		} catch (error) {
			if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
		}
		await delay(200);
	}
	throw Error("Standalone: Windows storage protection is not ready. Restart and retry setup or restore.");
}

function attachTerminal(win) {
	const wc = win.webContents;
	const { standalone } = require("./terminal/standalone.mjs");
	const { localHost } = require("./standalone.cjs");
	const storage = localHost(
		join(app.getPath("userData"), "standalone.sqlite"),
		safeStorage,
		require("./portable.cjs").windowsPicker(win),
		waitForWindowsKey,
	);
	const auth = require("./auth.cjs");
	const { erpBackground } = require("./terminal/erpBackground.mjs");
	const background = erpBackground({
		store: storage,
		enabled: auth.hasLocalSession,
		read: () => auth.readSession(true),
		forget: auth.forgetLocal,
		restore: (site, user, signal) => login(null, site, user, signal, true),
		notify: () => notify(),
	});
	const local = standalone({
		background,
		connectERP: (site) => login(win, site, undefined, undefined, true),
		// Ed25519 license-token verification for the pure logic in
		// terminal/license.mjs (the portal holds the private key; the
		// app embeds only the public key). Main-process crypto, the
		// renderer never verifies signatures itself.
		verifyLicense: (message, signature, publicKeyBase64) => {
			const crypto = require("node:crypto");
			const key = crypto.createPublicKey({
				key: Buffer.from(publicKeyBase64, "base64"),
				format: "der",
				type: "spki",
			});
			return crypto.verify(
				null,
				Buffer.from(message),
				key,
				Buffer.from(signature),
			);
		},
		...storage,
	});
	ipcMain.handle("terminal:standalone", async (event, data, ...extra) => {
		if (
			!authorize(wc, event, extra) ||
			!data ||
			JSON.stringify(data).length > (["billing", "records"].includes(data.op) ? 4000000 : 4096)
		)
			throw Error("Invalid standalone request");
		const exclusive = [
			"erpPush",
			"erpDisable",
			"erp",
			"local",
			"setup",
			"unlock",
			"settings",
			"add",
			"enable",
			"reset",
			"importPortable",
			"exportPortable",
			"backup",
			"sampleData",
			"eraseStore",
			"chooseBackupFolder",
			"setBackupPassword",
			"scheduledBackup",
			"license",
		].includes(data.op);
		if (exclusive) background.pause();
		try {
			const value = await local.run(data);
			if (
				(data.op === "billing" && !data.preview && (data.sale || data.refund)) ||
				(data.op === "records" && data.rows && !data.preview) ||
				(data.op === "drawer" && data.action)
			)
				background.wake(2500);
			return { value };
		} catch (error) {
			console.warn("Standalone operation failed", error.name);
			return {
				error: error.message.startsWith("Standalone:")
					? error.message.slice(12)
					: "Local storage unavailable. Preserve the database and restart.",
			};
		} finally {
			if (exclusive) background.resume();
		}
	});
	win.on("hide", local.lock);
	wc.on("render-process-gone", local.lock);
	let timer;
	function notify() {
		if (timer || wc.isDestroyed()) return;
		timer = setTimeout(() => {
			timer = null;
			if (!wc.isDestroyed()) wc.send("terminal:syncChanged");
		}, 120);
	}
	let monitor;
	const store = vault(join(app.getPath("userData"), "terminal.sqlite"), safeStorage, (state) =>
		monitor.delivery(state),
	);
	monitor = syncMonitor(notify, Date.now, store.history);
	// App identity for Settings: version plus the real userData folder
	// (%APPDATA%\pos-offline-pilot on Windows). The renderer never
	// supplies a path; the main process opens its own folder.
	ipcMain.handle("terminal:appInfo", (event, ...args) => {
		if (!authorize(wc, event, args)) throw Error("Unauthorized app info");
		return { version: app.getVersion(), dataFolder: app.getPath("userData") };
	});
	ipcMain.handle("terminal:openDataFolder", async (event, ...args) => {
		if (!authorize(wc, event, args)) throw Error("Unauthorized data folder");
		const problem = await shell.openPath(app.getPath("userData"));
		if (problem) throw Error("Could not open the data folder.");
	});
	ipcMain.handle("terminal:syncStatus", (event, ...args) => {
		if (!authorize(wc, event, args)) throw Error("Unauthorized sync status");
		return monitor.snapshot(store);
	});
	const controller = terminal({
		store,
		...require("./generated/checkout.cjs"),
		login: (site) => login(win, site),
		restore: (site, user) => login(win, site, user),
		restoreBackground: (site, user, signal) => login(null, site, user, signal),
		forget,
		progress: (event) => {
			if (!wc.isDestroyed()) wc.send("terminal:progress", event);
		},
	});
	const { watch } = require("./tray.cjs");
	const wake = watch(win, controller, monitor, background);
	const lock = () =>
		controller
			.lock()
			.catch(() => console.error("Unable to clear ERP session"))
			.finally(wake);
	wc.on("did-start-navigation", (_event, _url, inPlace, main) => {
		if (main && !inPlace) {
			local.lock();
			void lock();
		}
	});
	win.once("closed", () => {
		void lock();
		void store.close();
	});
	ipcMain.handle("terminal:request", async (event, action, data, ...extra) => {
		if (
			!authorize(wc, event, extra) ||
			![
				"login",
				"release",
				"openRegister",
				"previewClose",
				"localShift",
				"status",
				"lock",
				"prepare",
				"unlock",
				"search",
				"checkout",
				"resumeSession",
				"forgetSession",
				"connect",
				"sync",
				"refresh",
				"lookup",
				"customerDesk",
				"registerCash",
				"official",
			].includes(action)
		)
			throw Error("Unauthorized terminal operation");
		if (data !== undefined && JSON.stringify(data).length > 2048)
			throw Error("Invalid terminal request");
		try {
			const value = await monitor.track(action, () => controller.run(action, data));
			if (
				["localShift", "release", "forgetSession"].includes(action) ||
				(action === "checkout" &&
					["pay", "return", "cancel", "finishExchange", "closeShift"].includes(data?.op))
			)
				notify();
			if (
				["lock", "forgetSession", "release", "prepare", "unlock", "login", "connect"].includes(
					action,
				)
			)
				wake();
			return { value };
		} catch (error) {
			console.warn("Terminal operation failed", action, error.name);
			const message = error.message;
			return {
				error: /^(Handover:|SQLite unavailable|Checkout:|SQLite operation failed|Access denied|Invalid |Your opening|Open a POS|Profile,|Sign in|Check the|Enter |Use an HTTPS|Login |Cannot open|ERPNext |Price |POS configuration|Repeated |Missing |Unsupported |Pagination |User, |The profile|Access expired|Too many|Authorization |Terminal locked|Windows protected|Another terminal|Unlock |Prepare )/.test(
					message,
				)
					? message.slice(0, 200)
					: "Unable to complete this operation. Check your connection and local storage.",
			};
		}
	});
}
module.exports = { attachTerminal };
