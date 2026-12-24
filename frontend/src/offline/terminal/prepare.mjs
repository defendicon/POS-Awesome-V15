import { prepareRewards } from "./offlineBalances.mjs";
import { changeWindow, mergeRows } from "./changes.mjs";

// Host-neutral preparation. Remote pages remain invisible until the host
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
		...(response.offline_shifts &&
		response.register &&
		shift.balance_details?.length
			? {
					openingBalances: Object.fromEntries(
						shift.balance_details.map((row) => [
							row.mode_of_payment,
							Number(row.amount || 0),
						]),
					),
				}
			: {}),
		...(response.register ? { register: response.register } : {}),
		...(response.device_registers === true ? { independent: true } : {}),
		profile: selected,
		companyCurrency: response.company?.default_currency || profile.currency,
		allowNegativeStock:
			Number(response.stock_settings?.allow_negative_stock) === 1,
	};
}
export async function currentContext(site, call, register) {
	const user = await call("user");
	const response = await call(
		"opening",
		register ? { native: 1, register } : {},
	);
	if (register && response?.register !== register)
		throw Error("Profile, user or shift changed.");
	return openingContext(site, user, response);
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

// Retain only the authorized rows from the previous encrypted snapshot.
// Adjacent pages cover ordinary inserts/deletions that shift pagination boundaries.
export async function deltaPage(resource, params, index, previous, request) {
	const saved = await previous(resource, index);
	if (saved?.pageDigest && saved.digests?.length === saved.rows.length) {
		const probe = await request(resource, params, [], saved.pageDigest);
		if (
			probe?.unchanged === true &&
			probe.delta_version === 1 &&
			probe.page_digest === saved.pageDigest
		) {
			return {
				...probe,
				downloaded: 0,
				changes: saved.rows.map((data, i) => ({
					key: saved.digests[i],
					digest: saved.digests[i],
					data,
				})),
			};
		}
		requireData(probe?.compare_rows === true, "Invalid page comparison.");
	}
	const known = new Map();
	for (let i = Math.max(0, index - 1); i <= index + 1; i++) {
		const old = i === index ? saved : await previous(resource, i);
		if (!old?.digests) continue;
		requireData(
			old.digests.length === old.rows.length,
			"Invalid catalog references.",
		);
		old.digests.forEach((digest, j) => known.set(digest, old.rows[j]));
	}
	const response = await request(resource, params, [...known.keys()]);
	requireData(
		response?.delta_version === 1 && Array.isArray(response.changes),
		"Invalid delta response.",
	);
	let downloaded = 0;
	const changes = response.changes.map((change) => {
		requireData(
			typeof change.digest === "string" &&
				/^[0-9a-f]{64}$/.test(change.digest),
			"Invalid catalog reference.",
		);
		if (change.data) {
			downloaded++;
			return change;
		}
		requireData(known.has(change.digest), "Missing saved catalog row.");
		return {
			...change,
			key: change.digest,
			data: known.get(change.digest),
		};
	});
	return { ...response, changes, downloaded };
}
export async function prepare(
	context,
	call,
	stage,
	previous = async () => null,
	saved,
	{ preserveAccess = false, terminal } = {},
) {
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
	let csrf, window;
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
		const version = result.bootstrap?.checkout?.terminal_version;
		if (resource !== "bootstrap" && version >= 13) {
			if (!csrf) {
				const owner = await call(
					"handover",
					context.register ? { register: context.register } : {},
				);
				requireData(
					owner?.opening === context.opening &&
						owner.user === context.user &&
						owner.profile === p.name &&
						owner.csrf_token,
					"Invalid ERPNext session.",
				);
				csrf = owner.csrf_token;
			}
			if (version >= 14 && !window) {
				window = await changeWindow(
					(op, params) => call(op, params, csrf),
					context,
					saved,
					versions,
				);
				if (window.checkpoint) result.checkpoint = window.checkpoint;
				result.incremental = !!window.patches;
			}
		}
		const local =
			window?.patches && !window.reload.has(resource)
				? await mergeRows(
						resource,
						saved,
						(name, n) => previous(name, n, true),
						window.patches,
					)
				: null;
		while (true) {
			const params = { ...args };
			if (offsetResources.has(resource)) params.offset = cursor ?? 0;
			else if (cursor) params.start_after = cursor;
			let response;
			if (local) {
				const end = (page + 1) * 200;
				response = {
					schema_version: versions[resource],
					changes: local.rows
						.slice(page * 200, end)
						.map((data, i) => ({ key: String(i), data })),
					deleted: [],
					has_more: end < local.rows.length,
					next_offset: end,
				};
				if (!page)
					result.downloaded =
						(result.downloaded || 0) + local.downloaded;
			} else if (resource !== "bootstrap" && version >= 13) {
				response = await deltaPage(
					resource,
					params,
					page,
					previous,
					(name, options, known, previous) =>
						call(
							"delta",
							{
								opening: context.opening,
								resource: name,
								params: options,
								previous,
								known,
							},
							csrf,
						),
				);
				result.downloaded =
					(result.downloaded || 0) + response.downloaded;
			} else response = await call(resource, params);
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
			const fingerprints = new Map(
				pageRows.map((row, i) => [row, response.changes[i].digest]),
			);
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
				? local || offsetResources.has(resource)
					? response.next_offset
					: pageRows.at(-1)?.[cursorFields[resource]]
				: null;
			if (response.has_more) {
				requireData(
					!seen.has(next) &&
						(local || offsetResources.has(resource)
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
				...(response.delta_version === 1
					? {
							digests: rows.map((r) => fingerprints.get(r)),
							pageDigest:
								rows.length === pageRows.length
									? response.page_digest
									: undefined,
						}
					: {}),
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
	if (
		result.bootstrap?.checkout?.reward_snapshot === 2 &&
		csrf &&
		context.register &&
		terminal
	)
		result.rewardBook = await prepareRewards(
			result,
			call,
			csrf,
			saved?.rewardBook,
			crypto.randomUUID(),
			terminal,
		);
	const employees = await call("cashiers", {
		pos_profile: p.name,
		include_offline_access: preserveAccess ? 0 : 1,
	});
	requireData(Array.isArray(employees), "Invalid cashier response.");
	if (preserveAccess) {
		requireData(
			saved?.cashiers?.every((c) =>
				employees.some(
					(e) =>
						e.user === c.user &&
						Number(e.enabled) === 1 &&
						(e.pin_length == null || Number(e.pin_length) >= 4),
				),
			),
			"Profile, cashier access changed. Prepare again.",
		);
		result.cashiers = saved.cashiers;
	} else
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
		!preserveAccess &&
		!state.locked &&
		employees.some(
			(e) => Number(e.enabled) === 1 && e.user === state.active_cashier,
		)
			? state.active_cashier
			: null;
	const current = await currentContext(context.site, call, context.register);
	requireData(
		JSON.stringify(current) === JSON.stringify(context),
		"User, POS Profile or opening shift changed. Sign in again.",
	);
	result.prepared = Date.now();
	return result;
}
