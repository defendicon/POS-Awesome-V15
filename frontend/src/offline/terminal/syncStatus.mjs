// Only aggregate counts, timestamps and fixed messages can cross the lock screen.
export function pendingRecords({ pending, reports = 0, assignment }) {
	const queue = assignment?.queue || [];
	const openings =
		queue.filter((row) => row.start).length + Number(!!assignment?.start);
	const closings = queue.length;
	const movements =
		(assignment?.cashQueue?.length || 0) +
		queue.reduce((n, r) => n + (r.cashQueue?.length || 0), 0);
	return {
		invoices: pending,
		reports,
		openings,
		closings,
		...(movements ? { movements } : {}),
		total: pending + reports + openings + closings + movements,
	};
}

function problem(state, error) {
	const text = String(error?.message || "");
	if (state === "shiftClosed" || text.includes("ERPNext closed this shift"))
		return "ERPNext closed this shift. Keep the database and reconcile pending sales with a manager.";
	if (
		state === "auth" ||
		/Access denied|Invalid ERPNext session|Sign in again/i.test(text)
	)
		return "Check your ERPNext sign-in and permissions.";
	if (state === "review" || state === "shiftReview" || error?.review)
		return "Open POS and review rejected invoices or shifts before retrying.";
	if (/SQLite|storage|snapshot/i.test(text))
		return "Check device storage. Keep the existing database.";
	if (/profile|opening|ownership|configuration/i.test(text))
		return "Check the POS Profile and register assignment.";
	if (/unreachable|HTTP 5|network|timeout/i.test(text))
		return "ERPNext is unavailable. Check the connection.";
	if (state === "waiting")
		return "ERPNext confirmation is pending. Retry is automatic.";
	if (error) return "Sync could not finish. Check ERPNext and try again.";
	return "";
}

export function syncMonitor(notify, now = Date.now, storage) {
	let realtime = "disabled",
		lastInvoice = null,
		active = 0,
		deferred = false;
	let signal = 0,
		published = 0;
	function catalogChanged() {
		signal++;
		notify();
	}
	const issues = new Map();
	// Durable diagnostics never own the outbox or decide whether a sale is eligible.
	let history = [],
		readable = true;
	let writes = Promise.resolve();
	if (storage) {
		writes = writes
			.then(async () => {
				const saved = await storage.load();
				if (!saved) return;
				if (!Array.isArray(saved.history))
					throw Error("Invalid sync history");
				history = saved.history.slice(0, 100);
				lastInvoice =
					Math.max(lastInvoice || 0, saved.lastInvoice || 0) || null;
			})
			.catch(() => {
				readable = false;
				issue(
					"History",
					"Cannot read saved sync history. Preserve the database.",
				);
				notify();
			});
	}
	function record(source, message, failed = false) {
		const at = now();
		writes = writes
			.then(async () => {
				const last = history[0];
				if (
					last?.source === source &&
					last.message === message &&
					failed &&
					at - last.at < 60000
				) {
					history[0] = { ...last, at, count: last.count + 1 };
				} else {
					history = [
						{ source, message, at, failed, count: 1 },
						...history.slice(0, 99),
					];
				}
				if (storage && readable) {
					await storage.save({ history, lastInvoice });
					issue("History", "");
				}
			})
			.catch(() => {
				issue(
					"History",
					"Could not save sync history. Check device storage.",
				);
			})
			.finally(notify);
	}

	function issue(source, message) {
		if (!message) issues.delete(source);
		else issues.set(source, { source, message, at: now() });
	}
	function connection(value) {
		if (value === realtime) return;
		realtime = value;
		if (value === "live")
			record("Realtime", "Live connection established.");
		if (value === "fallback")
			record(
				"Realtime",
				"Live connection unavailable. Scheduled checks active.",
				true,
			);
		if (value === "expired")
			record("Realtime", "Saved session expired.", true);
		issue(
			"Realtime",
			value === "fallback"
				? "Live connection unavailable. Scheduled sync remains enabled."
				: value === "expired"
					? "Saved session expired. Sign in again."
					: "",
		);
		notify();
	}
	function delivery(state) {
		if (state === "submitted") {
			lastInvoice = now();
			record("Invoices", "Upload confirmed by ERPNext.");
		} else if (state === "uncertain")
			record("Invoices", problem("waiting"), true);
		else if (state === "review")
			record("Invoices", problem("review"), true);
		if (state === "review")
			issue(
				"Invoices",
				"An invoice needs review. Check the pending list.",
			);
		notify();
	}
	async function track(action, run) {
		const source = {
			refresh: "Catalog",
			prepare: "Catalog",
			sync: "Delivery",
			background: "Background",
			connect: "Session",
			resumeSession: "Session",
		}[action];
		if (!source) return run();
		const startedWith = signal;
		active++;
		if (action !== "background") notify();
		let skipped = false;
		const timer = action === "background" ? setTimeout(notify, 180) : null;
		try {
			const result = await run();
			const state = typeof result === "string" ? result : result?.state;
			if (state === "busy") {
				skipped = true;
				return result;
			}
			const message = problem(state);
			issue(source, message);
			if (message) record(source, message, true);
			else if (state === "updated" || action === "prepare")
				record("Catalog", "Catalog saved on device.");
			else if (
				state === "ready" &&
				action === "sync" &&
				!issues.has("Invoices")
			)
				record(source, "Queue checked.");
			else if (action === "connect" || result?.connected)
				record(source, "ERPNext session verified.");
			if (state === "updated" || action === "prepare") {
				issue("Delivery", "");
				deferred = false;
				published = Math.max(startedWith, published);
				issue("Catalog", "");
				issue("Background", "");
			} else if (state === "deferred") deferred = true;
			if (
				action === "connect" ||
				result?.connected ||
				state === "updated"
			)
				issue("Session", "");
			return result;
		} catch (error) {
			const message = problem(null, error);
			issue(source, message);
			record(source, message, true);
			throw error;
		} finally {
			active--;
			clearTimeout(timer);
			await writes;
			if (!skipped || action !== "background") notify();
		}
	}
	async function snapshot(store) {
		await writes;
		let lastCatalog = null,
			pending = null;
		try {
			const [current, inv] = await Promise.all([
				store.active(),
				store.inventory(),
			]);
			lastCatalog = current?.meta.prepared || null;
			pending = pendingRecords(inv);
			if (!pending.invoices) issue("Invoices", "");
			if (
				!pending.total &&
				issues.get("Delivery")?.message !== problem("auth")
			)
				issue("Delivery", "");
			issue("Storage", "");
		} catch {
			issue(
				"Storage",
				"Unable to read local sync status. Check device storage.",
			);
		}
		return {
			realtime,
			lastCatalog,
			lastInvoice,
			history: history.slice(),
			pending,
			deferred,
			catalogPending: signal > published,
			syncing: active > 0,
			errors: [...issues.values()].sort((a, b) => b.at - a.at),
		};
	}
	return { connection, delivery, track, snapshot, catalogChanged };
}
