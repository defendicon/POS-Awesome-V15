const api = "posawesome.posawesome.api.";
const sync = api + "offline_sync.";
const paths = new Map(
	Object.entries({
		user: "frappe.auth.get_logged_user",
 standaloneTrial:api+"standalone_sync.trial_balance",
 standaloneAudit:api+"standalone_sync.reconcile",
 standaloneProfile:api+"standalone_sync.inspect_profile",
 standaloneChanges:api+"standalone_sync.changes",
 standalonePost:api+"standalone_sync.post_record",
 standaloneBatch:api+"standalone_sync.ingest",
		handover: api + "terminal_cutover.status",
		checkpoint: sync + "terminal_changes.checkpoint",
		changes: sync + "terminal_changes.changes",
		delta: sync + "terminal_delta.page",
		fundGift: api + "terminal_rewards.fund",
		rewardSnapshot: api + "terminal_rewards.balances",
		registerCash: api + "terminal_cutover.register_cash",
		customerDesk: api + "terminal_cutover.customer_desk",
		lookup: api + "terminal_cutover.lookup",
		syncClose: api + "device_shifts.sync_close",
		openShift: api + "device_shifts.open_shift",
		previewClose: api + "device_shifts.preview_close",
		shiftReport: api + "terminal_cutover.shift_report",
		changeWriter: api + "terminal_cutover.change",
		review: sync + "invoices.terminal_review",
		exchange: sync + "invoices.terminal_exchange",
		source: sync + "invoices.terminal_source",
		probe: sync + "invoices.terminal_invoice_status",
		submit: sync + "invoices.submit_invoice_outbox_entry",
		opening: api + "shifts.check_opening_shift",
		cashiers: api + "employees.get_terminal_employees",
		terminal: api + "employees.get_terminal_state",
		bootstrap: sync + "bootstrap.sync_bootstrap_config",
		items: sync + "items.sync_items",
		customers: sync + "customers.sync_customers",
		prices: sync + "item_prices.sync_item_prices",
		stock: sync + "stock.sync_stock",
		rules: sync + "pricing_rules.sync_pricing_rules",
		currencies: sync + "currencies.sync_currency_scope",
		payments: sync + "payment_methods.sync_payment_method_currencies",
	}),
);
function siteOrigin(input) {
	if (typeof input !== "string" || input.length > 512)
		throw Error("Enter your ERPNext HTTPS origin.");
	const url = new URL(input.trim());
	if (
		url.protocol !== "https:" ||
		url.password ||
		url.username ||
		url.pathname !== "/" ||
		url.search ||
		url.hash
	)
		throw Error("Use an HTTPS site address without a path or credentials.");
	return url.origin;
}
function transport(origin, fetch) {
	const site = siteOrigin(origin);
	return async (operation, args = {}, csrf) => {
		if (!paths.has(operation)) throw Error("Unsupported request");
		const url = new URL("/api/method/" + paths.get(operation), site);
		const posting =
 operation==="standaloneTrial"||operation==="standaloneAudit"||operation==="standaloneBatch"||operation==="standalonePost"||operation==="standaloneChanges"||
			operation === "syncClose" ||
			operation === "openShift" ||
			operation === "previewClose" ||
			operation === "shiftReport" ||
			operation === "checkpoint" ||
			operation === "changes" ||
			operation === "delta" ||
			operation === "fundGift" ||
			operation === "rewardSnapshot" ||
			operation === "registerCash" ||
			operation === "customerDesk" ||
			operation === "lookup" ||
			operation === "review" ||
			operation === "exchange" ||
			operation === "submit" ||
			operation === "changeWriter";
		if (posting && !csrf)
			throw Error("Invalid ERPNext session. Sign in again.");
		if (!posting)
			for (const [name, value] of Object.entries(args)) {
				if (value !== undefined && value !== null)
					url.searchParams.set(
						name,
						typeof value === "object"
							? JSON.stringify(value)
							: String(value),
					);
			}
		let response;
		try {
			response = await fetch(url.href, {
				method: posting ? "POST" : "GET",
				...(posting ? { body: JSON.stringify(args) } : {}),
				credentials: "include",
				redirect: "error",
				cache: "no-store",
				headers: {
					Accept: "application/json",
					...(posting
						? {
								"Content-Type": "application/json",
								"X-Frappe-CSRF-Token": csrf,
							}
						: {}),
				},
				signal: AbortSignal.timeout(45000),
			});
		} catch {
			throw Error(
				"ERPNext is unreachable or redirected. Check the site and sign in again.",
			);
		}
		if ([401, 403].includes(response.status))
			throw Error(
				"Access denied. Sign in again or check POS permissions.",
			);
		if (posting && [400, 409, 417, 422].includes(response.status))
			throw Object.assign(
				Error(
					[
						"openShift",
						"previewClose",
						"syncClose",
						"changeWriter",
					].includes(operation)
						? "ERPNext rejected the shift change. Check the profile and reload the register."
						: "ERPNext rejected invoice",
				),
				{
					review: true,
				},
			);
		if (!response.ok)
			throw Error(
				"ERPNext " +
					operation +
					" failed (HTTP " +
					response.status +
					").",
			);
		if (
			response.redirected ||
			(response.url && new URL(response.url).origin !== site) ||
			!response.headers.get("content-type")?.includes("application/json")
		)
			throw Error("Invalid ERPNext session. Sign in again.");
		let body;
		try {
			body = await response.json();
		} catch {
			throw Error("Invalid ERPNext response. Sign in again.");
		}
		if (
			!Object.hasOwn(body, "message") ||
			body.exc ||
			(operation === "user" &&
				(!body.message || body.message === "Guest"))
		)
			throw Error("Invalid ERPNext session. Sign in again.");
		return body.message;
	};
}
module.exports = { siteOrigin, transport };
