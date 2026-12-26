import { erpLink } from "./erpLink.mjs";

// The host owns credentials, the timer and OS lifecycle. No renderer login is created.
export function erpBackground({
	store,
	enabled,
	read,
	restore,
	forget,
	now = Date.now,
	schedule = setTimeout,
	cancel = clearTimeout,
	notify = () => {},
}) {
	let timer,
		flight,
		stopped = false,
		paused = 0,
		failures = 0,
		rerun = false;
	let state = "waiting",
		lastSuccess = 0;
	let uploaded = 0,
		downloaded = 0;
	const status = () => ({ enabled: enabled(), state: enabled() ? state : "off", lastSuccess });
	function report() {
		const history = store.syncHistory?.() || [];
		return {
			...status(),
			lastSuccess: lastSuccess || history.find((x) => x.state === "synced")?.checked || 0,
			history,
		};
	}
	function mark(value) {
		state = value;
		notify(status());
	}
	function wake(delay = 1000) {
		cancel(timer);
		if (stopped || paused || !enabled()) return;
		if (flight) {
			rerun = true;
			return;
		}
		timer = schedule(() => void run(), delay);
	}
	function pause() {
		paused++;
		cancel(timer);
		flight?.abort();
	}
	function resume() {
		paused = Math.max(0, paused - 1);
		if (!paused) wake();
	}
	async function disable() {
		pause();
		try {
			await forget();
			lastSuccess = 0;
			failures = 0;
			mark("off");
		} finally {
			resume();
		}
	}
	async function sync(signal) {
		const check = () => {
			if (signal.aborted || stopped || paused) throw Error("Interrupted");
		};
		const saved = await read();
		check();
		if (!saved?.user || !saved.scope || !Number.isFinite(saved.expires) || saved.expires <= now())
			return "expired";
		const { scope } = saved;
		const row = await store.load();
		check();
		const local = row?.value,
			erp = local?.erp;
		if (
			!erp ||
			local.id !== scope.company ||
			erp.site !== saved.site ||
			JSON.stringify(erp.target) !== JSON.stringify(scope.target) ||
			JSON.stringify(erp.mapping) !== JSON.stringify(scope.mapping) ||
			JSON.stringify(local.settings) !== JSON.stringify(scope.mapping.local) ||
			erp.automatic !== scope.automatic
		)
			return "review";
		const book = await store.readBook(local.id);
		check();
		const bridge = erpLink(async () => {
			const session = await restore(saved.site, saved.user, signal);
			if (!session) throw Error("Standalone: Session expired.");
			try {
				check();
				if ((await session.call("user")) !== saved.user)
					throw Error("Standalone: Session expired.");
				return session;
			} catch (error) {
				await session.clear();
				if (/Invalid ERPNext session|Access denied/.test(error.message))
					throw Error("Standalone: Session expired.");
				throw error;
			}
		});
		try {
			const connection = await bridge.inspect(
				{ site: saved.site, profile: scope.target.profile },
				local,
				check,
			);
			check();
			if (JSON.stringify(connection.target) !== JSON.stringify(scope.target)) return "review";
			const options = { ...scope.mapping, automatic: scope.automatic, pull: scope.pull };
			await bridge.push(
				options,
				local,
				book,
				row.revision + book.revision,
				check,
				async () => {},
				store.writeBook,
				true,
			);
			check();
			if (
				erp.uploadRevision !== local.erp.uploadRevision ||
				erp.staff !== local.erp.staff ||
				!erp.complete ||
				local.erp.total ||
				local.erp.pulled ||
				JSON.stringify(erp.cursors) !== JSON.stringify(local.erp.cursors)
			)
				await store.save(row.revision, local, check);
			check();
			uploaded = local.erp.accepted;
			downloaded = local.erp.pulled || 0;
			lastSuccess = now();
			return "synced";
		} catch (error) {
			if (error.message === "Standalone: Session expired.") return "expired";
			if (local.erp?.error && !signal.aborted) {
				await store.save(row.revision, local, check);
				return "review";
			}
			throw error;
		} finally {
			await bridge.disconnect();
		}
	}
	async function run() {
		if (stopped || paused || !enabled()) return;
		if (flight) {
			rerun = true;
			return;
		}
		cancel(timer);
		const task = new AbortController();
		flight = task;
		uploaded = downloaded = 0;
		mark("syncing");
		let result = "retrying";
		try {
			result = await sync(task.signal);
		} catch {
			if (task.signal.aborted) result = "waiting";
		} finally {
			flight = undefined;
			if (!stopped && enabled()) {
				if (result !== "waiting") {
					try {
						store.logSync?.({ checked: now(), state: result, uploaded, downloaded });
					} catch (e) {
						console.warn("Background history unavailable", e.name);
					}
				}
				mark(result);
				failures = result === "retrying" ? Math.min(5, failures + 1) : 0;
				const delay = rerun
					? 1000
					: failures
						? 5000 * 2 ** failures
						: result === "synced"
							? 60000
							: 120000;
				rerun = false;
				wake(delay);
			}
		}
	}
	function stop() {
		stopped = true;
		cancel(timer);
		flight?.abort();
	}
	return { run, wake, pause, resume, disable, status, report, stop, enabled };
}
