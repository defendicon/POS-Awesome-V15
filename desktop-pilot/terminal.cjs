const { ipcMain, safeStorage, app } = require("electron");
const { join } = require("node:path");
const { vault } = require("./vault.cjs");
const { login, forget } = require("./auth.cjs");
const { authorize } = require("./boundary.cjs");
const { terminal } = require("./terminal/controller.mjs");

function attachTerminal(win) {
	const store = vault(
		join(app.getPath("userData"), "terminal.sqlite"),
		safeStorage,
	);
	const wc = win.webContents;
	const controller = terminal({
		store,
		...require("./generated/checkout.cjs"),
		login: (site) => login(win, site),
		restore: (site, user) => login(win, site, user),
		forget,
		progress: (event) => {
			if (!wc.isDestroyed()) wc.send("terminal:progress", event);
		},
	});
	const lock = () =>
		controller
			.lock()
			.catch(() => console.error("Unable to clear ERP session"));
	wc.on("did-start-navigation", (_event, _url, inPlace, main) => {
		if (main && !inPlace) void lock();
	});
	win.once("closed", () => {
		void lock();
		void store.close();
	});
	ipcMain.handle(
		"terminal:request",
		async (event, action, data, ...extra) => {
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
					"official",
				].includes(action)
			)
				throw Error("Unauthorized terminal operation");
			if (data !== undefined && JSON.stringify(data).length > 2048)
				throw Error("Invalid terminal request");
			try {
				return { value: await controller.run(action, data) };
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
		},
	);
}
module.exports = { attachTerminal };
