// Only aggregate counts, timestamps and fixed messages can cross the lock screen.
export function pendingRecords({ pending, reports = 0, assignment }) {
	const queue = assignment?.queue || [];
	const openings =
		queue.filter((row) => row.start).length + Number(!!assignment?.start);
	const closings = queue.length;
	return {
		invoices: pending,
		reports,
		openings,
		closings,
		total: pending + reports + openings + closings,
	};
}

function problem(state, error) {
	const text = String(error?.message || "");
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

export function syncMonitor(notify, now = Date.now) {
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
	function issue(source, message) {
		if (!message) issues.delete(source);
		else issues.set(source, { source, message, at: now() });
	}
	function connection(value) {
		if (value === realtime) return;
		realtime = value;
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
		if (state === "submitted") lastInvoice = now();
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
			issue(source, problem(state));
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
			issue(source, problem(null, error));
			throw error;
		} finally {
			active--;
			clearTimeout(timer);
			if (!skipped || action !== "background") notify();
		}
	}
	async function snapshot(store) {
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
			pending,
			deferred,
			catalogPending: signal > published,
			syncing: active > 0,
			errors: [...issues.values()].sort((a, b) => b.at - a.at),
		};
	}
	return { connection, delivery, track, snapshot, catalogChanged };
}
