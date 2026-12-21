// Host-neutral full preparation. Remote pages remain invisible until the host
// atomically publishes the returned manifest with every staged page.
const standard = "2026-04-09";
const versions = {
	bootstrap: standard,
	items: standard,
	customers: "2026-05-20",
	prices: "2026-12-19",
	stock: standard,
	payments: standard,
	rules: standard,
	currencies: standard,
};
const cursorFields = {
	items: "item_code",
	customers: "name",
	stock: "item_code",
};
const offsetResources = new Set(["prices", "rules", "currencies"]);
function requireData(ok, message) {
	if (!ok) throw Error(message);
}
const text = (value) => typeof value === "string" && Boolean(value.trim());
const numeric = (value) =>
	(typeof value === "number" || text(value)) &&
	Number.isFinite(Number(value));

export function openingContext(site, user, response) {
	const profile = response?.pos_profile,
		shift = response?.pos_opening_shift;
	requireData(
		text(user) &&
			user !== "Guest" &&
			text(shift?.name) &&
			shift.user === user &&
			shift.status === "Open" &&
			Number(shift.docstatus) === 1 &&
			!shift.pos_closing_shift,
		"Open a POS shift in ERPNext with this user first.",
	);
	requireData(
		profile &&
			[
				profile.name,
				profile.company,
				profile.warehouse,
				profile.currency,
				profile.selling_price_list,
				profile.modified,
			].every(text) &&
			!Number(profile.disabled) &&
			shift.pos_profile === profile.name &&
			shift.company === profile.company,
		"Profile, warehouse, currency or price list is missing or mismatched.",
	);
	const fields = [
		"name",
		"modified",
		"company",
		"warehouse",
		"currency",
		"selling_price_list",
		"customer",
		"customer_groups",
		"item_groups",
		"payments",
		"taxes_and_charges",
		"tax_category",
		"print_format",
		"letter_head",
		"write_off_account",
		"update_stock",
		"posa_offline_cache_max_age_hours",
		"posa_offline_stale_cache_action",
		"posa_allow_multi_currency",
		"posa_language",
		"posa_offline_cashier_access_hours",
		"posa_allow_offline_customer_credit",
		"posa_display_items_in_stock",
		"posa_allow_negative_stock",
		"posa_block_sale_beyond_available_qty",
		"ignore_pricing_rule",
		"cost_center",
		"posa_allow_user_to_edit_item_discount",
		"posa_max_discount_allowed",
		"posa_enable_below_cost_guard",
		"create_pos_invoice_instead_of_sales_invoice",
		"disable_rounded_total",
		"allow_discount_change",
	];
	const selected = Object.fromEntries(
		fields
			.filter((key) => Object.hasOwn(profile, key))
			.map((key) => [key, profile[key]]),
	);
	return {
		site,
		user,
		opening: shift.name,
		profile: selected,
		companyCurrency: response.company?.default_currency || profile.currency,
		allowNegativeStock:
			Number(response.stock_settings?.allow_negative_stock) === 1,
	};
}
export async function currentContext(site, call) {
	const user = await call("user");
	return openingContext(site, user, await call("opening"));
}
function verify(resource, change, p) {
	const row = change?.data;
	requireData(
		text(change?.key) && row && typeof row === "object",
		"Invalid " + resource + " record.",
	);
	const field = cursorFields[resource];
	if (field)
		requireData(text(row[field]), "Missing " + resource + " identity.");
	if (resource === "prices")
		requireData(
			text(row.item_code) &&
				text(row.name) &&
				text(row.price_list) &&
				numeric(row.price_list_rate),
			"Incomplete price record.",
		);
	if (resource === "stock")
		requireData(
			row.warehouse === p.warehouse && numeric(row.actual_qty),
			"Invalid warehouse or stock quantity.",
		);
	if (resource === "payments")
		requireData(
			row.company === p.company && row.pos_profile === p.name,
			"Payment scope changed.",
		);
	return row;
}

export async function prepare(context, call, stage) {
	const p = context.profile;
	const result = {
		...context,
		started: Date.now(),
		counts: {},
		pages: {},
		watermarks: {},
		schemas: {},
		cashiers: [],
	};
	const currencies = new Set([p.currency, context.companyCurrency]);
	const items = new Set(),
		customers = new Set();
	if (p.customer) customers.add(p.customer);
	for (const resource of Object.keys(versions)) {
		const seen = new Set(),
			ids = new Set();
		let cursor = null,
			page = 0,
			count = 0,
			expected = null,
			watermark = null;
		const args = {
			pos_profile: p.name,
			schema_version: versions[resource],
		};
		if (["bootstrap", "items"].includes(resource))
			args.include_checkout = 1;
		if (resource !== "payments") args.limit = 200;
		if (resource === "items") {
			args.price_list = p.selling_price_list;
			args.customer = p.customer || undefined;
		}
		if (resource === "currencies") {
			const pairs = [];
			for (const from_currency of currencies)
				for (const to_currency of currencies) {
					if (from_currency !== to_currency)
						pairs.push({ from_currency, to_currency });
				}
			args.currency_pairs = pairs;
		}
		while (true) {
			const params = { ...args };
			if (offsetResources.has(resource)) params.offset = cursor ?? 0;
			else if (cursor) params.start_after = cursor;
			const response = await call(resource, params);
			requireData(
				response?.schema_version === versions[resource] &&
					!response.full_resync_required &&
					Array.isArray(response.changes) &&
					Array.isArray(response.deleted) &&
					typeof response.has_more === "boolean",
				"Unsupported or incomplete " +
					resource +
					" response. Check the POS Awesome server version.",
			);
			if (resource === "prices" && response.scope?.record_count != null) {
				const size = Number(response.scope.record_count);
				requireData(
					Number.isSafeInteger(size) &&
						size >= 0 &&
						(expected === null || expected === size),
					"Price scope changed during sync.",
				);
				expected = size;
			}
			const pageRows = response.changes.map((change) => {
				const data = verify(resource, change, p);
				if (cursorFields[resource] || resource === "prices") {
					const id = data[cursorFields[resource] || "name"];
					requireData(
						!ids.has(id),
						"Repeated " + resource + " record. Retry sync.",
					);
					ids.add(id);
				}
				if (resource === "payments")
					for (const account of Object.values(data.mapping || {})) {
						const currency =
							typeof account === "string"
								? account
								: account?.currency ||
									account?.account_currency;
						if (text(currency) && currency.length === 3)
							currencies.add(currency);
					}
				return data;
			});
			const rows = pageRows.filter((row) => {
				if (resource === "items") items.add(row.item_code);
				if (resource === "customers") customers.add(row.name);
				if (resource === "stock") return items.has(row.item_code);
				if (resource === "prices")
					return (
						items.has(row.item_code) &&
						!row.supplier &&
						(!row.customer || customers.has(row.customer)) &&
						Number(row.selling ?? 1) === 1 &&
						!(
							row.price_list ===
								response.scope?.buying_price_list &&
							!Number(row.selling)
						)
					);
				return true;
			});
			if (resource === "bootstrap") {
				const lookup = (key) =>
					response.changes.find((row) => row.key === key)?.data;
				const main = lookup("bootstrap_config"),
					lists = lookup("price_list_meta");
				requireData(
					main?.company === p.company &&
						main.profile_name === p.name &&
						lists?.selected_price_list === p.selling_price_list,
					"POS configuration changed. Sign in again.",
				);
				if (lists.price_list_currency)
					currencies.add(lists.price_list_currency);
				result.bootstrap = main;
			}
			if (resource === "payments")
				requireData(rows.length === 1, "Missing payment settings.");
			count += rows.length;
			const next = response.has_more
				? offsetResources.has(resource)
					? response.next_offset
					: pageRows.at(-1)?.[cursorFields[resource]]
				: null;
			if (response.has_more) {
				requireData(
					!seen.has(next) &&
						(offsetResources.has(resource)
							? Number.isSafeInteger(next) && next > (cursor ?? 0)
							: text(next)),
					"Pagination stalled for " + resource + ".",
				);
				seen.add(next);
			}
			if (
				response.next_watermark &&
				(!watermark || response.next_watermark > watermark)
			)
				watermark = response.next_watermark;
			await stage({
				resource,
				page,
				rows,
				cursor: next,
				watermark,
				count,
			});
			page++;
			if (!response.has_more) break;
			cursor = next;
		}
		requireData(
			expected === null || expected === ids.size,
			"Price count changed. Retry sync.",
		);
		result.counts[resource] = count;
		result.pages[resource] = page;
		result.watermarks[resource] = watermark;
		result.schemas[resource] = versions[resource];
	}
	const employees = await call("cashiers", {
		pos_profile: p.name,
		include_offline_access: 1,
	});
	requireData(Array.isArray(employees), "Invalid cashier response.");
	result.cashiers = employees
		.filter(
			(row) =>
				Number(row.enabled) === 1 &&
				text(row.user) &&
				row.offline_access?.version === 1 &&
				Number.isFinite(row.offline_access.expires_at),
		)
		.map(({ user, full_name, offline_access }) => ({
			user,
			full_name,
			offline_access,
		}));
	const state = await call("terminal", { pos_profile: p.name });
	requireData(
		state?.pos_profile === p.name && typeof state.locked === "boolean",
		"Invalid terminal state.",
	);
	result.onlineCashier =
		!state.locked &&
		employees.some(
			(e) => Number(e.enabled) === 1 && e.user === state.active_cashier,
		)
			? state.active_cashier
			: null;
	const current = await currentContext(context.site, call);
	requireData(
		JSON.stringify(current) === JSON.stringify(context),
		"User, POS Profile or opening shift changed. Sign in again.",
	);
	result.prepared = Date.now();
	return result;
}
