const { app, Tray, Menu, nativeImage, powerMonitor, net } = require("electron");
const { hasSession, readSession } = require("./auth.cjs");
const { siteOrigin } = require("./transport.cjs");
const { listenCatalog } = require("./terminal/catalogEvents.mjs");
const { entry } = require("./boundary.cjs");

// Small white till on teal, drawn at twice the Windows tray resolution.
function icon() {
	const pixels = Buffer.alloc(32 * 32 * 4);
	for (let y = 0; y < 32; y++)
		for (let x = 0; x < 32; x++) {
			const white =
				(y >= 6 && y < 16 && x >= 9 && x < 23 && (x < 12 || x >= 20 || y < 9 || y >= 13)) ||
				(y >= 17 && y < 26 && x >= 5 && x < 27 && !(y >= 20 && y < 23 && x >= 17 && x < 24));
			pixels.writeUInt32LE(white ? 0xffffffff : 0xff007568, (y * 32 + x) * 4);
		}
	return nativeImage.createFromBitmap(pixels, { width: 32, height: 32 });
}

function watch(win, controller, monitor, background) {
	let tray,
		timer,
		running = false,
		quitting = false,
		resetting = false,
		reopen = false;
	let subscription,
		serial = 0;
	function detach(state = "disabled") {
		if (!subscription) return monitor.connection(state);
		clearTimeout(subscription.expiry);
		subscription.stop();
		monitor.connection(state);
		subscription = undefined;
	}
	async function subscribe() {
		const ticket = ++serial;
		if (!hasSession()) return detach();
		const saved = await readSession();
		if (ticket !== serial || quitting) return;
		if (!saved || !Number.isFinite(saved.expires) || saved.expires <= Date.now() || !saved.value)
			return detach(saved ? "expired" : "disabled");
		if (
			subscription?.saved.value === saved.value &&
			subscription.saved.site === saved.site &&
			subscription.saved.namespace === saved.namespace &&
			subscription.saved.expires === saved.expires
		)
			return;
		detach();
		const origin = siteOrigin(saved.site);
		const name = saved.namespace || new URL(origin).hostname;
		if (!/^[a-z0-9_][a-z0-9_.-]*$/i.test(name)) throw Error("Invalid site namespace");
		const { io } = require("./generated/socket.cjs");
		const socket = io(origin + "/" + name, {
			forceNew: true,
			autoConnect: false,
			transports: ["websocket"],
			extraHeaders: { Origin: origin, Cookie: "sid=" + saved.value },
			reconnectionDelayMax: 30000,
			timeout: 12000,
		});
		function expire() {
			const remaining = saved.expires - Date.now();
			if (remaining <= 0) return detach("expired");
			subscription.expiry = setTimeout(expire, Math.min(remaining, 86400000));
		}
		monitor.connection("connecting");
		socket.on("connect", () => monitor.connection("live"));
		const fallback = () => monitor.connection("fallback");
		socket.on("disconnect", fallback);
		socket.on("connect_error", fallback);
		const stop = listenCatalog(socket, () => {
			if (quitting || !hasSession() || Date.now() >= saved.expires) return detach();
			monitor.catalogChanged();
			if (!win.isDestroyed()) win.webContents.send("terminal:catalog");
			void tick();
		});
		subscription = { saved, stop };
		expire();
	}
	let failures = 0,
		rerun = false;
	const describe = (text) => tray?.setToolTip("POS Awesome · " + text);
	function schedule(ms) {
		clearTimeout(timer);
		if (!quitting && hasSession()) timer = setTimeout(tick, ms);
	}
	async function tick() {
		if (quitting || !hasSession()) return;
		if (running) {
			rerun = true;
			return;
		}
		running = true;
		let state;
		try {
			state = await monitor.track("background", () => controller.background());
		} catch (error) {
			console.warn("Background sync deferred", error.name);
			state = "waiting";
		} finally {
			running = false;
		}
		if (quitting || !hasSession()) return;
		const labels = {
			idle: "Queue synced",
			updated: "Catalog synced",
			deferred: "Catalog paused · finish saved work",
			busy: "Automatic sync",
			auth: "Sign in to resume sync",
			review: "Open POS to review pending work",
			waiting: "Pending · retrying automatically",
		};
		describe(labels[state] || labels.waiting);
		failures = state === "waiting" ? Math.min(4, failures + 1) : 0;
		if (rerun) {
			rerun = false;
			schedule(1000);
		} else if (state === "waiting") schedule(5000 * 2 ** failures);
		else if (state === "review" || state === "auth") schedule(120000);
		else if (state === "busy") schedule(15000);
		else schedule(10 * 60 * 1000);
	}
	function show() {
		if (quitting || win.isDestroyed()) return;
		if (resetting) {
			reopen = true;
			return;
		}
		if (win.isMinimized()) win.restore();
		win.show();
		win.focus();
	}
	function wake() {
		if (quitting) return;
		background?.wake(2500);
		if (!hasSession()) clearTimeout(timer);
		void subscribe().catch((error) => {
			monitor.connection("fallback");
			console.warn("Realtime unavailable. Scheduled sync remains active.", error.name);
		});
		if (!tray) {
			try {
				tray = new Tray(icon());
				tray.on("click", show);
				tray.setContextMenu(
					Menu.buildFromTemplate([
						{ label: "Open POS", click: show },
						{
							label: "Sync now",
							click: () => {
								void tick();
								void background?.run();
							},
						},
						{ type: "separator" },
						{
							label: "Exit POS and stop sync",
							click: () => app.quit(),
						},
					]),
				);
				describe(
					hasSession() || background?.enabled()
						? "Automatic sync · Close to tray"
						: "Open POS to sign in",
				);
			} catch (error) {
				tray?.destroy();
				tray = null;
				console.error("Tray unavailable", error.name);
				show();
			}
		}
		if (!hasSession())
			describe(background?.enabled() ? "Standalone sync · Close to tray" : "Open POS to sign in");
		failures = 0;
		schedule(2500);
	}
	async function reset() {
		if (resetting || quitting) return;
		resetting = true;
		win.hide();
		try {
			const locked = controller.lock();
			for (const child of win.getChildWindows()) child.destroy();
			await locked;
		} catch (error) {
			console.error("Session cleanup failed", error.name);
		}
		try {
			if (!quitting) await win.loadURL(entry);
		} catch (error) {
			console.error("Locked screen reload failed", error.name);
			app.quit();
		} finally {
			resetting = false;
			if (reopen) {
				reopen = false;
				show();
			}
			wake();
		}
	}
	let online = net.isOnline();
	const connectivity = setInterval(() => {
		const current = net.isOnline();
		if (!online && current) wake();
		online = current;
	}, 5000);
	function stop() {
		clearInterval(connectivity);
		quitting = true;
		background?.stop();
		detach();
		clearTimeout(timer);
		controller.interruptBackground();
		tray?.destroy();
		tray = null;
	}
	app.on("before-quit", stop);
	win.once("closed", stop);
	win.on("query-session-end", stop);
	win.on("close", (event) => {
		if (quitting || (!hasSession() && !background?.enabled())) return;
		if (!tray) wake();
		if (!tray) return;
		event.preventDefault();
		void reset();
	});
	app.on("second-instance", (_event, args) => {
		if (!args?.includes("--pos-tray")) show();
	});
	powerMonitor.on("resume", wake);
	powerMonitor.on("lock-screen", () => {
		if (!quitting && win.isVisible()) {
			reopen = true;
			void reset();
		}
	});
	wake();
	return wake;
}
module.exports = { watch };
