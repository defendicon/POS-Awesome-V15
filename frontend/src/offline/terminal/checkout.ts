import { evaluatePricingRules, round } from "../../lib/pricingEngine";
import { shouldBlockSaleForStock } from "../../posapp/utils/stock";
import { selectPrice } from "../itemPriceSelection";
import { validateScope } from "../receiptScope";
import { getInvoiceStockQuantity } from "../stockQuantity";
import {
	ensureInvoiceSubmissionIdentity,
	generateClientRequestId,
} from "../idempotency";
import { captureOfflineInvoiceTime } from "../invoiceTimestamp";

type Row = Record<string, any>;
function requireSale(ok: unknown, reason: string): asserts ok {
	if (!ok) throw Error("Checkout: " + reason);
}
const enabled = (x: unknown) => Number(x) === 1;
const sum = (rows: Row[], key: string) =>
	rows.reduce((total, r) => total + r[key], 0);

function availableStock(
	catalog: Row,
	code: string,
	reserved: Map<string, number>,
) {
	const bin = catalog.stock.find((b: Row) => b.item_code === code);
	return Number(bin?.actual_qty ?? 0) - (reserved.get(code) || 0);
}

export function quote(
	meta: Row,
	catalog: Row,
	cart: Row,
	reserved: Map<string, number>,
	now: Date,
) {
	const p = meta.profile,
		settings = meta.bootstrap.checkout;
	requireSale(
		settings?.timezone &&
			Number.isInteger(settings.precision) &&
			settings.precision >= 0 &&
			settings.precision <= 6,
		"Prepare again with the updated server.",
	);
	requireSale(
		!enabled(p.create_pos_invoice_instead_of_sales_invoice) &&
			!enabled(p.posa_enable_below_cost_guard) &&
			meta.companyCurrency === p.currency,
		"This invoice mode, cost policy or currency requires web checkout.",
	);
	const money = (v: number) => round(v, settings.precision);
	const customer = catalog.customers.find(
		(c: Row) => c.name === cart.customer,
	);
	requireSale(
		customer &&
			!enabled(customer.disabled) &&
			!customer.tax_category &&
			!p.tax_category,
		"Choose a synced customer without special tax rules.",
	);
	const invoice: Row = {
		doctype: "Sales Invoice",
		is_pos: 1,
		docstatus: 0,
		company: p.company,
		pos_profile: p.name,
		posa_pos_opening_shift: meta.opening,
		customer: customer.name,
		customer_name: customer.customer_name,
		currency: p.currency,
		price_list_currency: p.currency,
		conversion_rate: 1,
		plc_conversion_rate: 1,
		selling_price_list: customer.default_price_list || p.selling_price_list,
		warehouse: p.warehouse,
		set_warehouse: p.warehouse,
		cost_center: p.cost_center,
		update_stock: Number(p.update_stock || 0),
		taxes_and_charges: p.taxes_and_charges,
		ignore_pricing_rule: Number(p.ignore_pricing_rule || 0),
		posa_client_request_id: cart.id,
	};
	captureOfflineInvoiceTime(invoice, now, settings.timezone);
	const rules: Row[] = enabled(p.ignore_pricing_rule) ? [] : catalog.rules;
	requireSale(
		!rules.some(
			(r) =>
				r.apply_on === "Transaction" ||
				r.apply_rule_on_other ||
				r.mixed_conditions ||
				r.condition ||
				r.price_or_product_discount === "Product Discount",
		),
		"Complex pricing rules require web checkout.",
	);
	const reservations: Row[] = [];
	const items = cart.lines.map((line: Row) => {
		const code = line.code,
			qty = Number(line.qty);
		const item = catalog.items.find((i: Row) => i.item_code === code);
		requireSale(
			item?.stock_uom &&
				!enabled(item.disabled) &&
				!enabled(item.retailmind_locked_for_sale) &&
				!enabled(item.retailmind_controlled_item) &&
				!enabled(item.has_item_taxes) &&
				!enabled(item.has_serial_no) &&
				!enabled(item.has_batch_no) &&
				!item.item_tax_template &&
				!enabled(item.has_variants),
			"Item unavailable or needs batch, variant, serial or tax selection.",
		);
		requireSale(
			Number.isSafeInteger(qty) && qty > 0 && qty <= 999999,
			"Use a positive whole quantity.",
		);
		const uom = line.uom || item.stock_uom;
		const units = Array.isArray(item.item_uoms) ? item.item_uoms : [];
		const factor =
			uom === item.stock_uom
				? 1
				: Number(
						units.find((u: Row) => u.uom === uom)
							?.conversion_factor,
					);
		requireSale(Number.isFinite(factor) && factor > 0, "Unknown UOM.");
		const stock_qty = getInvoiceStockQuantity({
			qty,
			conversion_factor: factor,
		});
		let available;
		if (!enabled(item.is_stock_item) && Number(item.is_stock_item) !== 0)
			throw Error("Checkout: Missing stock policy.");
		if (enabled(item.is_stock_item)) {
			available = availableStock(catalog, code, reserved);
			requireSale(
				Number.isFinite(available) &&
					!shouldBlockSaleForStock({
						item,
						requestedQty: stock_qty,
						availableQty: available,
						posProfile: p,
						stockSettings: {
							allow_negative_stock: meta.allowNegativeStock,
						},
					}),
				"Insufficient available stock for " + code,
			);
			reservations.push({ item_code: code, stock_qty });
		}
		const list = invoice.selling_price_list;
		const rows = catalog.prices
			.filter(
				(r: Row) =>
					r.item_code === code &&
					r.price_list === list &&
					r.currency === p.currency &&
					!r.batch_no,
			)
			.map((r: Row) => ({ ...r, uom: r.uom || item.stock_uom }));
		const price = (unit: string) =>
			selectPrice(rows, {
				priceList: list,
				itemCode: code,
				customer: customer.name,
				date: invoice.posting_date,
				currency: p.currency,
				uom: unit,
			});
		const exact = price(uom);
		const base = exact
			? Number(exact.price_list_rate)
			: Number(price(item.stock_uom)?.price_list_rate) * factor;
		requireSale(
			base > 0 && Number.isFinite(base),
			"Missing valid selling price for " + code + " in " + list,
		);
		const matches = rules.filter(
			(r) =>
				r.target_type === "all" ||
				(["item_code", "item_group", "brand"].includes(r.target_type) &&
					r.target_value &&
					item[r.target_type] === r.target_value),
		);
		const { pricing, freebies } = evaluatePricingRules({
			item: { ...item, uom, conversion_factor: factor },
			qty: stock_qty,
			docQty: qty,
			baseRate: base,
			ctx: {
				customer: customer.name,
				customer_group: customer.customer_group,
				territory: customer.territory,
				price_list: list,
				currency: p.currency,
				date: invoice.posting_date,
			},
			indexes: { general: matches },
		});
		const discount = Number(line.discount ?? 0);
		requireSale(
			!freebies.length &&
				Number.isFinite(discount) &&
				discount >= 0 &&
				discount < 100,
			"Invalid discount or promotional item.",
		);
		const editable =
			enabled(p.posa_allow_user_to_edit_item_discount) &&
			!enabled(item.no_discount) &&
			!enabled(item.retailmind_non_discountable) &&
			!pricing.applied.length;
		requireSale(!discount || editable, "Manual discount is disabled.");
		const rate = round(pricing.rate * (1 - discount / 100)),
			discount_amount = round(base - rate),
			discount_percentage = round((discount_amount / base) * 100);
		requireSale(
			rate > 0 &&
				rate <= base &&
				(!enabled(item.retailmind_non_discountable) || rate === base) &&
				[item.max_discount, p.posa_max_discount_allowed].every(
					(limit) =>
						!(Number(limit) > 0) ||
						discount_percentage <= Number(limit),
				),
			"Rate or discount outside approved limits.",
		);
		return {
			item_code: code,
			item_name: item.item_name,
			warehouse: p.warehouse,
			stock_uom: item.stock_uom,
			uom,
			conversion_factor: factor,
			qty,
			stock_qty,
			price_list_rate: base,
			rate,
			discount_percentage,
			discount_amount,
			amount: money(qty * rate),
			available,
			editable,
			units: [
				...new Set([item.stock_uom, ...units.map((u: Row) => u.uom)]),
			],
		};
	});
	const total = money(sum(items, "amount"));
	const taxes: Row[] = settings.taxes?.map((t: Row) => ({
		...t,
		included_in_print_rate: enabled(meta.bootstrap.tax_inclusive) ? 1 : 0,
	}));
	requireSale(
		Array.isArray(taxes) &&
			(!p.taxes_and_charges ||
				(settings.template === p.taxes_and_charges && taxes.length)) &&
			taxes.every(
				(t) =>
					t.charge_type === "On Net Total" &&
					t.account_head &&
					Number(t.rate) >= 0 &&
					Number.isFinite(Number(t.rate)),
			),
		"This tax template requires web checkout.",
	);
	const inclusive = taxes.reduce(
		(n, t) => n + (enabled(t.included_in_print_rate) ? Number(t.rate) : 0),
		0,
	);
	const net_total = money(total / (1 + inclusive / 100));
	let remaining = money(total - net_total);
	const lastIncluded = taxes
		.map((t) => enabled(t.included_in_print_rate))
		.lastIndexOf(true);
	invoice.taxes = taxes.map((t, i) => {
		const tax_amount =
			i === lastIncluded
				? remaining
				: money((net_total * Number(t.rate)) / 100);
		if (enabled(t.included_in_print_rate))
			remaining = money(remaining - tax_amount);
		return { ...t, tax_amount };
	});
	const tax = money(sum(invoice.taxes, "tax_amount")),
		grand_total = money(net_total + tax);
	requireSale(
		grand_total > 0 &&
			Number.isSafeInteger(
				Math.round(grand_total * 10 ** settings.precision),
			),
		"Invalid invoice total.",
	);
	Object.assign(invoice, {
		items: items.map(
			({
				available: _available,
				editable: _editable,
				units: _units,
				...row
			}: Row) => row,
		),
		total,
		net_total,
		total_taxes_and_charges: tax,
		grand_total,
		total_qty: sum(items, "qty"),
	});
	const accounts = catalog.payments[0]?.mapping || {};
	const modes = p.payments
		.filter((r: Row) => {
			const a = accounts[r.mode_of_payment];
			return (
				a?.account &&
				a.account_type === "Cash" &&
				a.account_currency === p.currency
			);
		})
		.map((r: Row) => r.mode_of_payment);
	requireSale(
		modes.length,
		"A profile cash account in this currency is required.",
	);
	return { invoice, items, modes, reservations };
}

export { createReplay } from "./replay";
export function registerFor(store: Row, current: Row, access: Row) {
	const { id, meta } = current,
		p = meta.profile;
	const warehouse = [meta.site, p.company, p.warehouse];
	const scope = [...warehouse, meta.user, p.name, meta.opening, access.user];
	return store.register(id, scope, warehouse);
}

export async function checkout({
	current,
	access,
	store,
	command,
	check,
	now,
}: Row) {
	const { id, meta } = current,
		p = meta.profile;
	requireSale(
		access.token,
		"Lock and unlock with your offline PIN before billing.",
	);
	const warehouse = [meta.site, p.company, p.warehouse];
	const scope = [...warehouse, meta.user, p.name, meta.opening, access.user];
	const register = await registerFor(store, current, access);
	const { revision, sales } = register;
	if (command.op === "receipt") {
		const match = sales.find(
			(s: Row) =>
				s.own && s.invoice.posa_client_request_id === command.id,
		);
		requireSale(match, "Receipt unavailable.");
		validateScope(match.receipt, p);
		return {
			invoice: match.receipt,
			erp: match.journal?.erp,
			state: match.journal?.state,
			printFormat: p.print_format,
			letterHead: p.letter_head,
		};
	}
	const history = sales
		.filter((s: Row) => s.own)
		.map((s: Row) => ({
			id: s.invoice.posa_client_request_id,
			customer: s.invoice.customer,
			total: s.invoice.grand_total,
			currency: s.invoice.currency,
			date: s.invoice.posting_date,
			time: s.invoice.posting_time,
			canCancel: !s.attempts,
			status:
				s.journal?.state === "submitted"
					? "submitted"
					: s.expires > now()
						? "sending"
						: s.journal?.state === "review"
							? "review"
							: s.attempts
								? "uncertain"
								: "pending",
			erp: s.journal?.erp,
		}));
	const pending = history.filter((s: Row) => s.status !== "submitted");
	const submitted = history.filter((s: Row) => s.status === "submitted");
	if (command.op === "history") return { pending, submitted };
	const { op, code } = command;
	const preview = op === "preview";
	if (preview)
		requireSale(
			Array.isArray(command.codes) &&
				command.codes.length <= 30 &&
				command.codes.every((x: unknown) => typeof x === "string"),
			"Invalid preview.",
		);
	if (op !== "read" && !preview)
		requireSale(
			command.revision === revision,
			"Cart changed. Reload before retrying.",
		);
	// Keep parked carts in the same sealed cashier/opening record. A payment
	// replaces only the current cart in the same transaction as the outbox insert.
	const { parked = [], ...active } = register.cart || {
		customer: p.customer || "",
		lines: [],
	};
	const cart: Row = active;
	const commit = async (draft: Row | null, request?: string, sale?: Row) => {
		if (parked.length && (!request || sale))
			draft = {
				...(draft || { customer: p.customer || "", lines: [] }),
				parked,
			};
		await register.change(draft, request, sale, check);
		return { saved: sale ? request : undefined };
	};
	if (op === "cancel") {
		requireSale(
			pending.some((r: Row) => r.id === command.id && r.canCancel),
			"Only unsent invoices can be cancelled.",
		);
		return commit(null, command.id);
	}

	if (op === "add")
		requireSale(
			typeof code === "string" && code.length > 0,
			"Invalid item.",
		);
	if (op === "park") {
		requireSale(
			cart.id && cart.lines.length && cart.id === command.id,
			"Reload the active sale.",
		);
		parked.push({ ...cart, saved: now() });
		return commit(null);
	}
	if (op === "resumeDraft") {
		requireSale(
			!cart.lines.length,
			"Save or cancel the current cart first.",
		);
		const index = parked.findIndex((d: Row) => d.id === command.id);
		requireSale(index >= 0, "Draft no longer available.");
		const [draft] = parked.splice(index, 1);
		return commit({
			customer: draft.customer,
			lines: draft.lines,
			id: draft.id,
		});
	}
	if (op === "clearCart") {
		requireSale(
			cart.id && cart.id === command.id,
			"Reload the active sale.",
		);
		return commit(null);
	}
	if (op === "customer") {
		requireSale(
			typeof command.customer === "string" && command.customer.length > 0,
			"Invalid customer.",
		);
		cart.customer = command.customer;
	} else if (op === "add") {
		const existing = cart.lines.find((r: Row) => r.code === code);
		const qty = command.qty ?? 1;
		requireSale(
			Number.isSafeInteger(qty) && qty > 0,
			"Use a positive whole quantity.",
		);
		if (existing) existing.qty += qty;
		else cart.lines.push({ code, qty, discount: 0 });
	} else if (op === "remove")
		cart.lines = cart.lines.filter((r: Row) => r.code !== code);
	else if (op === "edit") {
		const row = cart.lines.find((r: Row) => r.code === code);
		requireSale(row, "Unknown cart line.");
		Object.assign(row, {
			qty: Number(command.qty),
			discount: Number(command.discount),
			uom: command.uom,
		});
	} else
		requireSale(["read", "pay", "preview"].includes(op), "Unknown action.");
	if (!preview && cart.lines.length && !cart.id)
		cart.id = generateClientRequestId("inv");
	if (!cart.lines.length) delete cart.id;
	if (op === "remove") return commit(cart);
	const summary = {
		drafts: parked.map((d: Row) => ({
			id: d.id,
			customer: d.customer,
			count: d.lines.length,
			saved: d.saved,
		})),
		revision,
		id: cart.id,
		generation: id,
		pending,
		submitted,
		customer: cart.customer,
		lines: cart.lines,
	};
	if (!preview && !cart.lines.length) {
		requireSale(op !== "pay", "Empty cart.");
		return op === "read" ? summary : commit(cart);
	}
	const reserved = new Map<string, number>();
	for (const sale of sales.filter(
		(s: Row) =>
			s.journal?.state !== "submitted" || s.journal.generation === id,
	))
		for (const r of sale.reservations)
			reserved.set(
				r.item_code,
				(reserved.get(r.item_code) || 0) + r.stock_qty,
			);
	const catalog: Row = {};
	const groups = new Set<string>();
	const codes = new Set<string>(
		preview ? command.codes : cart.lines.map((r: Row) => r.code),
	);
	for (const resource of [
		"items",
		"customers",
		"prices",
		"stock",
		"payments",
		"rules",
	]) {
		const rows: Row[] = [];
		for (let i = 0; i < meta.pages[resource]; i++) {
			check();
			const page = await store.page(id, resource, i);
			for (const row of page.rows) {
				if (
					preview &&
					resource === "items" &&
					typeof row.item_group === "string" &&
					row.item_group
				)
					groups.add(row.item_group);
				if (
					resource === "customers"
						? row.name === cart.customer
						: resource === "payments" ||
							resource === "rules" ||
							codes.has(row.item_code)
				)
					rows.push(row);
			}
		}
		catalog[resource] = rows;
	}
	check();
	if (preview) {
		// Quote one stock unit with the same customer, reservation and profile rules as Add.
		const instant = new Date(now());
		const customer = catalog.customers.find(
			(c: Row) => c.name === cart.customer,
		);
		return {
			list: customer?.default_price_list || p.selling_price_list,
			customerName: customer?.customer_name,
			groups: [...groups].sort(),
			rows: command.codes.map((code: string) => {
				const item = catalog.items.find(
					(r: Row) => r.item_code === code,
				);
				const actual_qty = enabled(item?.is_stock_item)
					? availableStock(catalog, code, reserved)
					: undefined;
				try {
					const { items } = quote(
						meta,
						catalog,
						{
							customer: cart.customer,
							lines: [{ code, qty: 1, discount: 0 }],
						},
						reserved,
						instant,
					);
					return { rate: items[0].rate, actual_qty };
				} catch (error) {
					if (
						!(
							error instanceof Error &&
							error.message.startsWith("Checkout:")
						)
					)
						throw error;
					return { blocked: error.message, actual_qty };
				}
			}),
		};
	}
	let result;
	try {
		result = quote(meta, catalog, cart, reserved, new Date(now()));
	} catch (error) {
		if (
			op === "read" &&
			error instanceof Error &&
			error.message.startsWith("Checkout:")
		)
			return { ...summary, blocked: error.message };
		throw error;
	}
	const { invoice, items, modes, reservations } = result;
	const display = {
		items,
		modes,
		total: invoice.grand_total,
		net: invoice.net_total,
		tax: invoice.total_taxes_and_charges,
		list: invoice.selling_price_list,
		date: invoice.posting_date,
	};
	if (op === "read") return { ...summary, ...display };
	if (op !== "pay") return commit(cart);
	requireSale(
		command.id === cart.id &&
			command.date === display.date &&
			command.total === display.total &&
			command.generation === id,
		"Quote changed. Review again.",
	);
	requireSale(
		modes.includes(command.mode) && command.paid === display.total,
		"Enter the exact cash payment.",
	);
	const data: Row = {};
	ensureInvoiceSubmissionIdentity(invoice, data);
	const account = catalog.payments[0].mapping[command.mode].account;
	Object.assign(invoice, {
		payments: [
			{
				mode_of_payment: command.mode,
				account,
				amount: display.total,
				type: "Cash",
			},
		],
		paid_amount: display.total,
		outstanding_amount: 0,
		posa_cashier: access.user,
	});
	const receipt = structuredClone(invoice);
	invoice._posa_offline_cashier_token = access.token;
	return commit(null, cart.id, {
		invoice,
		data,
		receipt,
		scope,
		reservations,
		journal: {
			state: "pending",
			created: invoice._posa_offline_created_at,
		},
	});
}
