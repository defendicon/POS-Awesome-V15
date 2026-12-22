const {
	app,
	BrowserWindow,
	dialog,
	protocol,
	ipcMain,
	session,
} = require("electron");
const { Worker } = require("node:worker_threads");
const { join } = require("node:path");
const { readFile } = require("node:fs/promises");
const { entry, authorize, assetPath } = require("./boundary.cjs");

protocol.registerSchemesAsPrivileged([
	{
		scheme: "posa",
		privileges: { standard: true, secure: true, supportFetchAPI: true },
	},
]);
const types = {
	html: "text/html",
	js: "text/javascript",
	css: "text/css",
	png: "image/png",
	svg: "image/svg+xml",
	woff2: "font/woff2",
	woff: "font/woff",
	ttf: "font/ttf",
	eot: "application/vnd.ms-fontobject",
};

function runStorage(command) {
	return new Promise((resolve, reject) => {
		const worker = new Worker(join(__dirname, "worker.cjs"), {
			workerData: {
				file: join(app.getPath("userData"), "pilot.sqlite"),
				command,
			},
		});
		worker.once("message", resolve);
		worker.once("error", reject);
		worker.once("exit", () => reject(Error("Storage unavailable")));
	});
}

async function launch() {
	const root = join(__dirname, "ui");
	const files = new Set(
		JSON.parse(await readFile(join(root, "assets.json"), "utf8")),
	);
	session.defaultSession.setPermissionCheckHandler(() => false);
	session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) =>
		callback(false),
	);
	session.defaultSession.webRequest.onBeforeRequest((request, callback) => {
		callback({
			cancel:
				!request.url.startsWith("posa://app/") &&
				!request.url.startsWith("data:") &&
				!(
					request.resourceType === "webSocket" &&
					request.url === "wss://localhost:8181/"
				),
		});
	});
	protocol.handle("posa", async (request) => {
		const key = assetPath(request.url, files);
		const type = key && types[key.split(".").pop()];
		if (!type || request.method !== "GET")
			return new Response(null, { status: 404 });
		try {
			return new Response(await readFile(join(root, key)), {
				headers: {
					"Content-Type": type,
					"X-Content-Type-Options": "nosniff",
					"Content-Security-Policy":
						"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src wss://localhost:8181; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
				},
			});
		} catch {
			console.error("Missing local asset", key);
			return new Response(null, { status: 404 });
		}
	});
	const win = new BrowserWindow({
		show: !process.argv.includes("--pos-tray"),
		width: 1040,
		height: 740,
		autoHideMenuBar: true,
		webPreferences: {
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			preload: join(__dirname, "preload.cjs"),
		},
	});
	win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	win.webContents.on("will-navigate", (event) => event.preventDefault());
	let state;
	ipcMain.handle("pilot:startup", (event, ...args) => {
		if (!authorize(win.webContents, event, args))
			throw Error("Unauthorized startup");
		state ??= runStorage().catch((error) => {
			console.error("Pilot storage failure", error.name);
			throw Error("Storage unavailable");
		});
		return state;
	});
	const { validateCommand } = require("./wire.mjs");
	let busy = false;
	ipcMain.handle("pilot:storage", async (event, command, ...args) => {
		if (!authorize(win.webContents, event, args) || !state || busy)
			throw Error("Storage unavailable");
		validateCommand(command);
		busy = true;
		try {
			const startup = await state;
			// Only the local diagnostic is enabled until authenticated enrollment.
			if (
				command.op === "read"
					? command.keys.length !== 1 ||
						command.keys[0] !== "pilot.check"
					: command.remove.length ||
						command.put.length !== 1 ||
						command.put[0].key !== "pilot.check" ||
						command.put[0].value !== startup.launches
			)
				throw Error("Unauthorized storage operation");
			return await runStorage(command);
		} finally {
			busy = false;
		}
	});
	require("./terminal.cjs").attachTerminal(win);
	await win.loadURL(entry);
}

if (!app.requestSingleInstanceLock()) app.quit();
else
	app.whenReady()
		.then(launch)
		.catch((error) => {
			console.error("Pilot launch failed", error);
			dialog.showErrorBox(
				"POS Offline Pilot",
				"Local files could not load. Repair this installation without deleting terminal data.",
			);
			app.quit();
		});
app.on("window-all-closed", () => app.quit());
