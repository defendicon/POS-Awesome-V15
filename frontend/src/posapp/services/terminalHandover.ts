import { validatePreflight } from "../../offline/terminal/handover.mjs";
import { webQueries } from "../../offline/storage/webQueries";
import { prepareSafeRefresh } from "./safeRefresh";
import { EXCHANGE_SESSION_STORAGE_KEY } from "../utils/exchangeSessionStorage";

const key = "posa_handover_v1";
const lock = "posa-open-till";
const method = "posawesome.posawesome.api.terminal_cutover.";
export function observeTill(onChange: () => void) {
	const release = new AbortController();
	let done: () => void = () => {};
	const alive = new Promise<void>((resolve) => {
		done = resolve;
	});
	if (navigator.locks)
		void navigator.locks
			.request(
				lock,
				{ mode: "shared", signal: release.signal },
				() => alive,
			)
			.catch((e) => {
				if (!release.signal.aborted)
					console.error("Till tracking failed", e);
			});
	function changed(e: StorageEvent) {
		if (e.key === key) onChange();
	}
	window.addEventListener("storage", changed);
	return () => {
		window.removeEventListener("storage", changed);
		done();
		release.abort();
	};
}
export function stopped() {
	return Boolean(localStorage.getItem(key));
}
async function server(action: string, args: Record<string, unknown> = {}) {
	const res = await (window as any).frappe.call({
		method: method + action,
		type: action === "status" ? "GET" : "POST",
		args,
	});
	const value = res?.message;
	if (!value?.opening || value.user !== (window as any).frappe.session.user)
		throw Error("No authorized online opening.");
	return value;
}
async function alone() {
	if (!navigator.locks?.query)
		throw Error("This browser cannot verify other POS tabs.");
	const locks = await navigator.locks.query();
	if (
		locks.held?.filter((l) => l.name === lock).length !== 1 ||
		locks.pending?.some((l) => l.name === lock)
	)
		throw Error("Close all other POS tabs before transfer.");
}
export async function freezeTill(busy: () => boolean) {
	await alone();
	const current = await server("status");
	if (current.state !== "Web") throw Error("Opening already reserved.");
	const { db, assertOfflineDataCanBeCleared } = await import(
		"../../offline/db"
	);
	const report = await prepareSafeRefresh(busy);
	validatePreflight(report);
	await assertOfflineDataCanBeCleared();
	const outbox = await webQueries(db).list("invoice_outbox");
	const last = outbox
		.filter(
			(r) =>
				r.status === "acknowledged" &&
				r.invoice?.posa_pos_opening_shift === current.opening &&
				r.invoice?.pos_profile === current.profile,
		)
		.sort((a, b) =>
			String(b.acknowledged_at).localeCompare(String(a.acknowledged_at)),
		)[0];
	await alone();
	if (busy() || sessionStorage.getItem(EXCHANGE_SESSION_STORAGE_KEY))
		throw Error("Complete current operations and exchanges first.");
	const marker = JSON.stringify({
		opening: current.opening,
		user: current.user,
		profile: current.profile,
	});
	localStorage.setItem(key, marker);
	if (localStorage.getItem(key) !== marker)
		throw Error("Could not pause this till.");
	const result = await server("change", {
		action: "freeze",
		opening: current.opening,
		report: JSON.stringify({
			...report,
			lastAcknowledged: last?.invoice_name || "",
		}),
	});
	if (result.state !== "Ready")
		throw Error("Transfer unconfirmed. Recheck online.");
	return result.opening;
}
export async function detectWindowsOwner() {
	const api = (window as any).frappe;
	if (!api?.session?.user || !api?.call || navigator.onLine === false) return;
	const { message: owner } = await api.call({
		method: method + "web_owner",
		type: "GET",
		silent: true,
	});
	if (
		owner?.independent &&
		owner.state === "Web" &&
		owner.user === api.session.user
	) {
		const previous = JSON.parse(localStorage.getItem(key) || "null");
		if (
			previous?.user === owner.user &&
			previous.opening === owner.opening &&
			previous.profile === owner.profile
		)
			localStorage.removeItem(key);
		return owner;
	}
	if (
		owner?.state !== "Native" ||
		owner.user !== api.session.user ||
		!owner.opening ||
		!owner.profile ||
		!owner.marker
	)
		return;
	if (!stopped())
		localStorage.setItem(
			key,
			JSON.stringify({
				user: owner.user,
				opening: owner.opening,
				profile: owner.profile,
			}),
		);
	const previous = JSON.parse(localStorage.getItem(key) || "null");
	if (
		previous?.user === owner.user &&
		previous.opening === owner.opening &&
		previous.profile === owner.profile
	)
		return owner;
}
export async function recoverTill(
	opening: string,
	marker: string,
	reason: string,
) {
	const previous = JSON.parse(localStorage.getItem(key) || "null");
	const current = await server("status");
	if (
		!previous ||
		current.opening !== opening ||
		current.marker !== marker ||
		current.state !== "Native" ||
		previous.user !== current.user ||
		previous.opening !== opening ||
		previous.profile !== current.profile ||
		reason.trim().length < 8
	)
		throw Error("Check the original opening, owner and recovery reason.");
	const result = await server("change", {
		action: "recover",
		opening,
		marker,
		report: JSON.stringify({
			confirm: opening,
			device_retired: true,
			reason: reason.trim(),
		}),
	});
	if (
		result.opening !== opening ||
		result.state !== "Web" ||
		result.profile !== current.profile
	)
		throw Error("Recovery unconfirmed. Check the opening online.");
	localStorage.removeItem(key);
	window.location.reload();
}
export async function resumeTill() {
	const current = await server("status");
	const previous = JSON.parse(localStorage.getItem(key) || "null");
	if (
		!previous ||
		previous.user !== current.user ||
		previous.opening !== current.opening ||
		previous.profile !== current.profile
	)
		throw Error("Return to the original user and opening.");
	const result =
		current.state === "Ready"
			? await server("change", {
					action: "cancel",
					opening: current.opening,
					marker: current.marker,
				})
			: current;
	if (result.state !== "Web")
		throw Error("Release the Windows till before resuming.");
	localStorage.removeItem(key);
	window.location.reload();
}
