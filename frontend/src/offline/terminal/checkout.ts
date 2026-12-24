import { availableReward } from "./offlineBalances.mjs";
import { pendingCustomers } from "./customerQueue.mjs";
import { catalogIndex } from "./catalogIndex.mjs";
import { resolveMixedQuantities } from "./promotions";
import { recordShift, shiftView } from "./shifts";
import { localOffer } from "./promotions";
export { tenderSummary } from "./totals";
import { tenderSummary, taxTotals } from "./totals";
import {
	localReturnSource,
	assertSource,
	cashReturn,
	exchangeIntent,
} from "./sources";
import { trackingFields, trackingOptions } from "./tracking";
import {
	getItemCostFloor,
	getItemLossRisk,
} from "../../posapp/utils/lossPrevention";
import { tenderOptions, settle, cashSettlement } from "./settlement";
import {
	inDateRange,
	matchParty,
	matchPriceListAndCurrency,
	evaluateTransactionPricingRules,
	evaluatePricingRules,
	round,
} from "../../lib/pricingEngine";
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

function unitPrice(
	catalog: Row,
	item: Row,
	list: string,
	customerName: string,
	date: string,
	currency: string,
) {
	const code = item.item_code;
	const rows = catalog.prices
		.filter(
			(r: Row) =>
				r.item_code === code &&
				r.price_list === list &&
				r.currency === currency &&
				!r.batch_no,
		)
		.map((r: Row) => ({ ...r, uom: r.uom || item.stock_uom }));
	const price = (unit: string) =>
		selectPrice(rows, {
			priceList: list,
			itemCode: code,
			customer: customerName,
			date: date,
			currency: currency,
			uom: unit,
		});
	return price;
}
function selectDate(date: unknown, settings: Row) {
	requireSale(
		settings.change_date &&
			typeof date === "string" &&
			/^\d{4}-\d{2}-\d{2}$/.test(date) &&
			Number.isFinite(Date.parse(date)) &&
			new Date(date).toISOString().slice(0, 10) === date,
		"Invalid or unauthorized posting date.",
	);
	return date;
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
	const posInvoice = enabled(p.create_pos_invoice_instead_of_sales_invoice);
	requireSale(
		meta.companyCurrency === p.currency ||
			enabled(p.posa_allow_multi_currency),
		"Invoice currency differs from company currency. Use web checkout.",
	);
	requireSale(
		!posInvoice || settings.terminal_version >= 8,
		"POS Invoice needs updated server support. Refresh the profile.",
	);
	requireSale(
		!enabled(p.posa_enable_below_cost_guard) || settings.floor,
		"Refresh the cost policy online or use web checkout.",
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
		doctype: posInvoice ? "POS Invoice" : "Sales Invoice",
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
	if (cart.date) {
		invoice.posting_date = selectDate(cart.date, settings);
		invoice.set_posting_time = 1;
	}
	captureOfflineInvoiceTime(invoice, now, settings.timezone);
	if (meta.companyCurrency !== p.currency) {
		const fx = catalog.currencies
			?.filter(
				(r: Row) =>
					!r.name &&
					r.from_currency === p.currency &&
					r.to_currency === meta.companyCurrency &&
					r.date &&
					r.date <= invoice.posting_date &&
					Number(r.exchange_rate) > 0 &&
					Number.isFinite(Number(r.exchange_rate)),
			)
			.sort((a: Row, b: Row) => b.date.localeCompare(a.date))[0];
		requireSale(
			fx,
			"Refresh the profile for a dated exchange rate in the invoice currency.",
		);
		invoice.conversion_rate = invoice.plc_conversion_rate = Number(
			fx.exchange_rate,
		);
	}
	const rules: Row[] = enabled(p.ignore_pricing_rule) ? [] : catalog.rules;
	const gifts: Row[] = [];
	const promoItems = new Map<string, number>();
	const checks: ((factor: number) => void)[] = [];
	const context = {
		customer: customer.name,
		customer_group: customer.customer_group,
		territory: customer.territory,
		price_list: invoice.selling_price_list,
		currency: p.currency,
		date: invoice.posting_date,
	};
	function addGift(g: Row) {
		const target = catalog.items.find(
			(i: Row) => i.item_code === g.item_code,
		);
		requireSale(
			!settings.floor?.enabled &&
				settings.terminal_version >= 8 &&
				!cart.order &&
				target?.stock_uom &&
				enabled(target.is_stock_item) &&
				!target.item_tax_template &&
				![
					"disabled",
					"has_batch_no",
					"has_serial_no",
					"has_variants",
					"has_item_taxes",
					"retailmind_controlled_item",
					"retailmind_locked_for_sale",
					"retailmind_non_discountable",
					"no_discount",
				].some((k) => enabled(target[k])) &&
				Number.isSafeInteger(g.qty) &&
				g.qty > 0 &&
				!Number(g.rate),
			"This promotion requires web checkout.",
		);
		promoItems.set(g.item_code, (promoItems.get(g.item_code) || 0) + g.qty);
	}
	const warnings: string[] = [];
	const approvalItems: string[] = [];
	const reservations: Row[] = [];
	const measured = cart.lines.map((line: Row) => {
		const code = line.code,
			qty = Number(line.qty);
		const item = catalog.items.find((i: Row) => i.item_code === code);
		requireSale(
			item?.stock_uom &&
				!enabled(item.disabled) &&
				!enabled(item.retailmind_locked_for_sale) &&
				!enabled(item.retailmind_controlled_item) &&
				!enabled(item.has_item_taxes) &&
				!item.item_tax_template &&
				!enabled(item.has_variants),
			"Item unavailable or needs variant or tax selection.",
		);
		requireSale(
			Number.isFinite(qty) &&
				qty > 0 &&
				qty <= 999999 &&
				round(qty, 6) === qty,
			"Use a positive quantity with up to six decimals.",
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
		return { line, code, item, qty, uom, units, factor, stock_qty };
	});
	const lineRules = resolveMixedQuantities(
		rules,
		measured,
		settings.terminal_version,
	);
	const items = measured.map(
		({ line, code, item, qty, uom, units, factor, stock_qty }: Row) => {
			const whole = (unit: string) =>
				!Array.isArray(settings.whole_uoms) ||
				settings.whole_uoms.includes(unit);
			requireSale(
				(!whole(uom) || Number.isInteger(qty)) &&
					(!whole(item.stock_uom) || Number.isInteger(stock_qty)),
				"This UOM requires whole quantities.",
			);
			const trace = trackingFields(
				item,
				line,
				invoice.posting_date,
				stock_qty,
				catalog.reservedRows || [],
			);
			if (
				trace.batch_no &&
				catalog.prices.some(
					(r: Row) =>
						r.item_code === code &&
						r.batch_no === trace.batch_no &&
						r.price_list === invoice.selling_price_list,
				)
			)
				throw Error(
					"Checkout: Batch-specific pricing requires web checkout.",
				);
			let available;
			if (
				!enabled(item.is_stock_item) &&
				Number(item.is_stock_item) !== 0
			)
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
				reservations.push({ item_code: code, stock_qty, ...trace });
			}
			const list = invoice.selling_price_list;
			const price = unitPrice(
				catalog,
				item,
				list,
				customer.name,
				invoice.posting_date,
				p.currency,
			);
			const exact = price(uom);
			const base = exact
				? Number(exact.price_list_rate)
				: Number(price(item.stock_uom)?.price_list_rate) * factor;
			requireSale(
				base > 0 && Number.isFinite(base),
				"Missing valid selling price for " + code + " in " + list,
			);
			const matches = lineRules.filter(
				(r) =>
					r.target_type === "all" ||
					(["item_code", "item_group", "brand"].includes(
						r.target_type,
					) &&
						r.target_value &&
						item[r.target_type] === r.target_value),
			);
			requireSale(
				!matches.some(
					(r) =>
						(enabled(r.is_cumulative) ||
							r.apply_rule_on_other ||
							r.mixed_conditions ||
							r.condition) &&
						inDateRange(context.date, r.valid_from, r.valid_upto) &&
						matchParty(
							r,
							context.customer,
							context.customer_group,
							context.territory,
						) &&
						matchPriceListAndCurrency(
							r,
							context.price_list,
							context.currency,
						),
				),
				"Complex pricing rules require web checkout.",
			);
			const { pricing, freebies } = evaluatePricingRules({
				item: { ...item, uom, conversion_factor: factor },
				qty: stock_qty,
				docQty: qty,
				baseRate: base,
				ctx: context,
				indexes: { general: matches },
			});
			const discount =
				line.unitDiscount === undefined
					? Number(line.discount ?? 0)
					: (line.unitDiscount / base) * 100;
			requireSale(
				Number.isFinite(discount) && discount >= 0 && discount < 100,
				"Invalid discount or promotional item.",
			);
			const editable =
				enabled(p.posa_allow_user_to_edit_item_discount) &&
				!enabled(item.no_discount) &&
				!enabled(item.retailmind_non_discountable) &&
				!pricing.applied.length &&
				!freebies.length;
			requireSale(!discount || editable, "Manual discount is disabled.");
			const rate = round(pricing.rate * (1 - discount / 100)),
				discount_amount = round(base - rate),
				discount_percentage = round((discount_amount / base) * 100);
			requireSale(
				rate > 0 &&
					rate <= base &&
					(!enabled(item.retailmind_non_discountable) ||
						rate === base) &&
					[item.max_discount, p.posa_max_discount_allowed].every(
						(limit) =>
							!(Number(limit) > 0) ||
							discount_percentage <= Number(limit),
					),
				"Rate or discount outside approved limits.",
			);
			const policy = settings.floor;
			if (freebies.length) {
				requireSale(
					!trace.use_serial_batch_fields &&
						!enabled(item.no_discount) &&
						!enabled(item.retailmind_non_discountable) &&
						uom === item.stock_uom,
					"This promotion requires web checkout.",
				);
				freebies.forEach(addGift);
			}
			checks.push((ratio) => {
				if (ratio < 1) {
					const effective = round(100 * (1 - (rate * ratio) / base));
					requireSale(
						!enabled(item.no_discount) &&
							!enabled(item.retailmind_non_discountable) &&
							[
								item.max_discount,
								p.posa_max_discount_allowed,
							].every(
								(limit) =>
									!(Number(limit) > 0) ||
									effective <= Number(limit),
							),
						"Transaction discount exceeds item or profile limits.",
					);
				}
				if (policy?.enabled) {
					// Only the server-synced buying list is authoritative for this policy.
					const comparison = {
						conversion_rate: invoice.conversion_rate,
						item_code: code,
						stock_uom: item.stock_uom,
						uom,
						conversion_factor: factor,
						rate: rate * ratio,
						qty,
						_buying_prices_by_uom: item._buying_prices_by_uom,
					};
					requireSale(
						getItemCostFloor(comparison) ||
							policy.missing_cost_action === "Allow",
						"Missing buying price for " +
							code +
							". Refresh the catalog.",
					);
					if (
						getItemLossRisk(comparison, {
							minimumMarginPercentage:
								policy.minimum_margin_percentage,
						})
					) {
						requireSale(
							policy.action === "Warning Only" ||
								(settings.terminal_version >= 10 &&
									policy.action ===
										"POS Supervisor Override"),
							code +
								(policy.action === "POS Supervisor Override"
									? " requires supervisor authorization in web POS."
									: " is below the profile minimum rate."),
						);
						if (policy.action === "POS Supervisor Override")
							approvalItems.push(code);
						warnings.push(
							code + " is below the profile minimum rate.",
						);
					}
				}
			});
			return {
				item_code: code,
				...(cart.order
					? {
							sales_order: cart.order.name,
							so_detail: line.so_detail,
						}
					: {}),
				...trace,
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
					...new Set([
						item.stock_uom,
						...units.map((u: Row) => u.uom),
					]),
				],
			};
		},
	);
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
	const header = evaluateTransactionPricingRules({
		cartAmount: total,
		cartQty: sum(items, "qty"),
		ctx: context,
		indexes: { general: rules },
	});
	let discount = 0;
	if (header.pricing.applied.length) {
		discount = money(total - header.pricing.rate);
		requireSale(
			!cart.order &&
				!enabled(meta.bootstrap.tax_inclusive) &&
				discount >= 0 &&
				discount < total,
			"This transaction rule needs web POS.",
		);
		invoice.apply_discount_on = "Net Total";
		invoice.discount_amount = discount;
	}
	if (cart.coupon) {
		const offer = cart.coupon;
		requireSale(
			!cart.order &&
				!posInvoice &&
				!discount &&
				!enabled(meta.bootstrap.tax_inclusive) &&
				!promoItems.size &&
				!header.freebies.length &&
				offer.customer === customer.name &&
				offer.total === total &&
				(offer.gift ? offer.amount === 0 : offer.amount > 0) &&
				offer.amount < total,
			"Remove the offer and review current totals.",
		);
		if (offer.gift) addGift({ item_code: offer.gift, qty: offer.count });
		else {
			discount = offer.amount;
			invoice.apply_discount_on = "Net Total";
			invoice.discount_amount = discount;
		}
		invoice.posa_offers = [
			{
				offer_name: offer.name,
				offer: offer.kind || "Grand Total",
				row_id: offer.name,
				apply_on: offer.scope,
				coupon_based: offer.code ? 1 : 0,
				coupon: offer.coupon || undefined,
				give_item: offer.gift,
				offer_applied: 1,
				discount_amount: discount,
			},
		];
		if (offer.code)
			invoice.posa_coupons = [
				{
					coupon: offer.coupon,
					pos_offer: offer.name,
					coupon_code: offer.code,
					type: "Promotional",
					applied: 1,
					customer: customer.name,
				},
			];
	}
	checks.forEach((check) => check(discount ? (total - discount) / total : 1));
	header.freebies.forEach(addGift);
	for (const [code, qty] of promoItems) {
		const target = catalog.items.find((i: Row) => i.item_code === code);
		const sold = sum(
			reservations.filter((r) => r.item_code === code),
			"stock_qty",
		);
		requireSale(
			availableStock(catalog, code, reserved) >= sold + qty,
			"Insufficient stock for the free units of " + code,
		);
		reservations.push({ item_code: code, stock_qty: qty });
		gifts.push({
			item_code: code,
			item_name: target.item_name,
			warehouse: p.warehouse,
			stock_uom: target.stock_uom,
			uom: target.stock_uom,
			conversion_factor: 1,
			qty,
			stock_qty: qty,
			price_list_rate: 0,
			rate: 0,
			amount: 0,
			is_free_item: 1,
		});
	}
	const {
		net_total,
		tax,
		grand_total,
		taxes: calculated,
	} = taxTotals(money(total - discount), taxes, settings.precision);
	invoice.taxes = calculated;
	requireSale(
		grand_total > 0 &&
			Number.isSafeInteger(
				Math.round(grand_total * 10 ** settings.precision),
			),
		"Invalid invoice total.",
	);
	Object.assign(invoice, {
		items: [...items, ...gifts].map(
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
		total_qty: sum(items, "qty") + sum(gifts, "qty"),
	});
	const accounts = catalog.payments[0]?.mapping || {};
	const options = tenderOptions(
		p,
		accounts,
		settings,
		cart.customer,
		invoice.doctype,
	);
	const preferred = p.payments?.find((r: Row) =>
		enabled(r.default),
	)?.mode_of_payment;
	const modes = [...options.types.keys()].sort(
		(a, b) => Number(b === preferred) - Number(a === preferred),
	);
	requireSale(
		modes.length || options.credit,
		"A profile cash account or an eligible payment method in this currency is required.",
	);
	return {
		invoice,
		items,
		modes,
		reservations,
		options,
		warnings,
		gifts,
		approvalItems,
	};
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
	index = catalogIndex(store),
	command,
	source,
	reward,
	review,
	exchange,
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
	const settings = meta.bootstrap.checkout;
	const book = register.cart?.shifts || { pending: [] };
	const shift =
		settings?.terminal_version >= 12 || register.cart?.shifts
			? shiftView(book, sales, settings, p)
			: undefined;
	if (command.op === "receipt") {
		const match = sales.find(
			(s: Row) =>
				s.own && s.invoice.posa_client_request_id === command.id,
		);
		requireSale(match, "Receipt unavailable.");
		validateScope(match.receipt, p);
		return {
			invoice: match.receipt,
			cashChange: match.cashChange,
			exchange: match.exchange,
			erp: match.journal?.erp,
			state: match.journal?.state,
			printFormat: p.print_format,
			printer: meta.bootstrap.checkout?.printer,
			letterHead: p.letter_head,
		};
	}
	const history = sales
		.filter((s: Row) => s.own)
		.map((s: Row) => ({
			id: s.invoice.posa_client_request_id,
			customer: s.invoice.customer,
			exchange: s.exchange,
			returnAgainst: s.invoice.return_against,
			order: s.invoice.items?.[0]?.sales_order,
			total: s.invoice.grand_total,
			currency: s.invoice.currency,
			date: s.invoice.posting_date,
			time: s.invoice.posting_time,
			canCancel:
				!s.attempts &&
				!s.exchange &&
				(!s.shift || s.shift === shift?.id),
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
	if (command.op === "history")
		return {
			pending,
			submitted,
			shift,
			revision,
			tenders: tenderSummary(sales, settings?.precision),
		};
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
	delete cart.shifts;
	const commit = async (draft: Row | null, request?: string, sale?: Row) => {
		if (parked.length && (!request || sale))
			draft = {
				...(draft || { customer: p.customer || "", lines: [] }),
				parked,
			};
		if (book.active || book.last) {
			draft = {
				...(draft || { customer: p.customer || "", lines: [] }),
				shifts: book,
			};
			if (sale) sale.shift = book.active?.id;
		}
		await register.change(draft, request, sale, check);
		return { saved: sale ? request : undefined };
	};
	if (op === "openShift" || op === "closeShift") {
		requireSale(
			shift && !parked.length && !cart.lines.length && !cart.exchange,
			"Clear carts and drafts before changing shift.",
		);
		recordShift(book, shift, command, access, now(), settings.precision);
		return commit(null);
	}
	requireSale(
		!shift?.closed || preview || ["read", "cancel"].includes(op),
		"Open a cashier shift first.",
	);
	if (cart.exchange && !preview) {
		const intent = cart.exchange;
		if (op === "read")
			return {
				generation: id,
				revision,
				pending,
				submitted,
				lines: cart.lines,
				drafts: [],
				tenders: tenderSummary(sales, settings?.precision),
				customer: cart.customer,
				exchange: {
					local: intent.local,
					id: intent.id,
					difference: intent.difference,
					against: intent.credit.return_against,
					mode: intent.sale.payments[0]?.mode_of_payment,
					total: intent.sale.grand_total,
				},
			};
		requireSale(
			op === "finishExchange" && intent.id === command.id,
			"Recover this exchange before starting another sale.",
		);
		if (intent.local) {
			const invoice = { ...intent.sale, outstanding_amount: 0 };
			return commit(null, intent.id, {
				invoice,
				receipt: invoice,
				scope,
				reservations: intent.reservations,
				exchange: {
					against: intent.credit.return_against,
					difference: intent.difference,
					allocated: intent.sale.outstanding_amount,
				},
				exchangeRequest: {
					credit: intent.credit,
					sale: intent.sale,
					token: access.token,
				},
				journal: {
					state: "pending",
					generation: id,
					created: invoice._posa_offline_created_at,
				},
			});
		}
		const completed = await exchange(intent);
		check();
		requireSale(
			completed?.client_request_id === intent.id &&
				completed.reference &&
				completed.return_invoice &&
				completed.replacement_invoice,
			"Review the exchange online.",
		);
		const invoice = { ...intent.sale, outstanding_amount: 0 };
		const result = await commit(null, intent.id, {
			invoice,
			data: {},
			receipt: invoice,
			scope,
			reservations: intent.reservations,
			exchange: {
				...completed,
				against: intent.credit.return_against,
				difference: intent.difference,
				allocated: intent.sale.outstanding_amount,
			},
			journal: {
				state: "submitted",
				erp: completed.replacement_invoice,
				generation: id,
				created: invoice._posa_offline_created_at,
			},
		});
		return { ...result, completed: completed.reference };
	}
	if (op === "return" || op === "returnOptions" || op === "quoteReturn") {
		const partial = op !== "return" || command.quantities !== undefined;
		requireSale(
			settings?.returns && !cart.lines.length && !parked.length,
			"Close the current carts and check the profile return permission.",
		);
		const match = sales.find(
			(sale: Row) =>
				sale.own &&
				sale.journal?.state === "submitted" &&
				sale.invoice.posa_client_request_id === command.id,
		);
		const name = match?.journal?.erp;
		requireSale(
			name &&
				!match.exchange &&
				!sales.some(
					(sale: Row) =>
						(sale.invoice.return_against === name &&
							(!partial ||
								sale.journal?.state !== "submitted")) ||
						sale.exchange?.against === name,
				),
			"Already returned, pending or unavailable.",
		);
		validateScope(match.receipt, p);
		const local =
			partial &&
			command.offline === true &&
			settings.terminal_version >= 11;
		const remote = local
			? localReturnSource(
					match.receipt,
					name,
					sales,
					settings,
					new Date(now()),
				)
			: await source(partial ? "partial" : "return", name);
		check();
		if (partial) {
			assertSource(remote, match.receipt);
			requireSale(
				remote.remaining && remote.refundable > 0,
				"Refresh return limits online.",
			);
			for (const line of match.receipt.items) {
				const used = sales
					.filter((x: Row) => x.invoice.return_against === name)
					.flatMap((x: Row) => x.invoice.items)
					.filter((r: Row) => r.item_code === line.item_code)
					.reduce((n: number, r: Row) => n + Math.abs(r.qty), 0);
				requireSale(
					(remote.remaining[line.item_code] ?? 0) <=
						round(line.qty - used, 6),
					"Server return quantity needs review.",
				);
			}
			const canCredit =
				settings.credit &&
				!!match.receipt.customer &&
				match.receipt.customer !== p.customer;
			if (command.credit)
				requireSale(
					canCredit && command.credit === true,
					"Credit note unavailable for this customer.",
				);
			if (op === "returnOptions")
				return {
					canCredit,
					lines: match.receipt.items.map((r: Row) => ({
						code: r.item_code,
						uom: r.uom,
						max: remote.remaining[r.item_code] ?? 0,
						batch: r.batch_no,
						serials: r.serial_no,
					})),
				};
		}
		const { invoice, data } = cashReturn(
			match.receipt,
			remote,
			access.user,
			new Date(now()),
			settings.timezone,
			partial
				? {
						quantities: command.quantities,
						settings,
						credit: command.credit === true,
					}
				: undefined,
		);
		if (local) data.terminal_return = true;
		if (op === "quoteReturn") return { refund: -invoice.grand_total };
		if (partial)
			requireSale(
				command.refund === -invoice.grand_total,
				"Confirm the updated refund.",
			);
		const receipt = structuredClone(invoice);
		invoice._posa_offline_cashier_token = access.token;
		// A queued refund never increases available stock. Wait for a new server snapshot.
		return commit(null, invoice.posa_client_request_id, {
			invoice,
			data,
			receipt,
			scope,
			returnOf: command.id,
			reservations: [],
			journal: {
				state: "pending",
				created: invoice._posa_offline_created_at,
			},
		});
	}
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
			localCustomer: draft.localCustomer,
			lines: draft.lines,
			id: draft.id,
			date: draft.date,
			coupon: draft.coupon,
			...(draft.order ? { order: draft.order } : {}),
		});
	}
	if (op === "clearCart") {
		requireSale(
			cart.id && cart.id === command.id,
			"Reload the active sale.",
		);
		return commit(null);
	}
	if (cart.order)
		requireSale(
			["read", "preview", "pay"].includes(op),
			"Cancel the linked order before editing this cart.",
		);
	if (["add", "edit", "order", "offer", "removeOffer"].includes(op))
		delete cart.coupon;
	if (op === "removeOffer") return commit(cart);
	if (op === "order") {
		requireSale(
			settings?.orders &&
				!enabled(p.create_pos_invoice_instead_of_sales_invoice) &&
				!cart.lines.length &&
				typeof command.name === "string" &&
				command.name.trim(),
			"Choose an order with an empty Sales Invoice cart.",
		);
		const name = command.name.trim();
		requireSale(
			!parked.some((d: Row) => d.order?.name === name) &&
				!sales.some((sale: Row) =>
					sale.invoice.items?.some(
						(r: Row) => r.sales_order === name,
					),
				),
			"This order is already parked or invoiced.",
		);
		const order = await source("order", name);
		check();
		requireSale(
			order.items?.length &&
				new Set(order.items.map((row: Row) => row.item_code)).size ===
					order.items.length,
			"Check order lines in web POS.",
		);
		cart.order = order;
		delete cart.localCustomer;
		cart.customer = order.customer;
		cart.lines = order.items.map((row: Row) => ({
			code: row.item_code,
			qty: Number(row.qty),
			uom: row.uom,
			so_detail: row.so_detail,
			discount: 0,
		}));
	} else if (op === "date") {
		if (command.date) cart.date = selectDate(command.date, settings);
		else delete cart.date;
		delete cart.coupon;
	} else if (op === "customer") {
		delete cart.coupon;
		requireSale(
			typeof command.customer === "string" && command.customer.length > 0,
			"Invalid customer.",
		);
		delete cart.localCustomer;
		if (command.customer.startsWith("local-") && store.customers) {
			const match = (
				await pendingCustomers(store.customers, meta, access.user)
			).find((r: Row) => "local-" + r.id === command.customer);
			check();
			if (match)
				cart.localCustomer = { ...match.fields, request_id: match.id };
		}
		cart.customer = command.customer;
	} else if (op === "add") {
		const existing = cart.lines.find((r: Row) => r.code === code);
		const qty = command.qty ?? 1;
		requireSale(
			Number.isFinite(qty) && qty > 0,
			"Use a positive quantity with up to six decimals.",
		);
		if (
			existing &&
			(existing.batch ||
				existing.serials ||
				command.batch ||
				command.serials)
		)
			throw Error(
				"Checkout: Remove the tracked row before changing its batch or serials.",
			);
		if (existing) existing.qty = round(existing.qty + qty, 6);
		else
			cart.lines.push({
				code,
				qty,
				discount: 0,
				batch: command.batch,
				serials: command.serials,
			});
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
		if (command.unitDiscount !== undefined) {
			requireSale(
				Number.isFinite(command.unitDiscount) &&
					command.unitDiscount >= 0,
				"Enter a valid discount per unit.",
			);
			row.unitDiscount = command.unitDiscount;
		}
	} else
		requireSale(
			["read", "pay", "preview", "exchange", "offer"].includes(op),
			"Unknown action.",
		);
	if (!preview && cart.lines.length && !cart.id)
		cart.id = generateClientRequestId("inv");
	if (!cart.lines.length) delete cart.id;
	if (op === "remove") {
		delete cart.coupon;
		return commit(cart);
	}
	const clock: Row = {};
	captureOfflineInvoiceTime(clock, new Date(now()), settings.timezone);
	const summary = {
		shift,
		offlineExchange: settings?.terminal_version >= 12,
		offlineReturns: settings?.terminal_version >= 11,
		offer: cart.coupon?.name,
		offlineOffers: !!settings?.promotions,
		offlineSupervisor:
			access.supervisor === true && settings?.terminal_version >= 11,
		offers:
			settings?.terminal_version >= 10 &&
			!enabled(p.create_pos_invoice_instead_of_sales_invoice) &&
			!cart.order
				? settings.offers || []
				: null,
		date: cart.date || clock.posting_date,
		manualDate: !!cart.date,
		changeDate: !!settings?.change_date,
		tenders: op === "read" ? tenderSummary(sales, settings?.precision) : [],
		order: cart.order?.name,
		allowExchange:
			!!settings?.exchange &&
			!!settings?.returns &&
			!enabled(p.create_pos_invoice_instead_of_sales_invoice),
		allowOrders:
			!!settings?.orders &&
			!enabled(p.create_pos_invoice_instead_of_sales_invoice),
		allowReturns:
			!!settings?.returns &&
			!enabled(p.create_pos_invoice_instead_of_sales_invoice),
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
		localName: cart.localCustomer?.customer_name,
		doctype: enabled(p.create_pos_invoice_instead_of_sales_invoice)
			? "POS Invoice"
			: "Sales Invoice",
		lines: cart.lines,
	};
	if (!preview && !cart.lines.length) {
		requireSale(!["pay", "offer"].includes(op), "Empty cart.");
		return op === "read" ? summary : commit(cart);
	}
	const reservedRows: Row[] = [];
	const reserved = new Map<string, number>();
	for (const sale of sales.filter(
		(s: Row) =>
			s.journal?.state !== "submitted" || s.journal.generation === id,
	))
		for (const r of sale.reservations) {
			reservedRows.push(r);
			reserved.set(
				r.item_code,
				(reserved.get(r.item_code) || 0) + r.stock_qty,
			);
		}
	const catalog: Row = { reservedRows };
	const groups = new Set<string>();
	const codes = new Set<string>(
		preview ? command.codes : cart.lines.map((r: Row) => r.code),
	);
	if (!preview && cart.coupon?.gift) codes.add(cart.coupon.gift);
	for (const resource of [
		"rules",
		"items",
		"customers",
		"prices",
		"stock",
		"payments",
		...(p.currency === meta.companyCurrency ? [] : ["currencies"]),
	]) {
		const keys =
			resource === "customers"
				? [cart.customer]
				: ["items", "prices", "stock"].includes(resource)
					? codes
					: null;
		const { rows, groups: itemGroups } = await index.select(
			current,
			resource,
			keys,
			check,
		);
		if (resource === "rules")
			for (const row of rows) if (row.free_item) codes.add(row.free_item);
		if (preview && resource === "items")
			for (const group of itemGroups) groups.add(group);
		catalog[resource] = rows;
		if (resource === "customers" && cart.localCustomer) {
			const { customer_group, territory, customer_name } =
				cart.localCustomer;
			catalog.customers = [
				{
					name: cart.customer,
					customer_group,
					territory,
					customer_name,
				},
			];
		}
	}
	check();
	if (preview) {
		// Quote one stock unit with the same customer, reservation and profile rules as Add.
		const instant = new Date(now());
		const previewDate: Row = cart.date
			? { posting_date: cart.date, set_posting_time: 1 }
			: {};
		captureOfflineInvoiceTime(
			previewDate,
			instant,
			meta.bootstrap.checkout?.timezone,
		);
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
				const tracking = trackingOptions(
					item,
					previewDate.posting_date,
					reservedRows,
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
							date: cart.date,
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
					const amount =
						customer && item
							? unitPrice(
									catalog,
									item,
									customer.default_price_list ||
										p.selling_price_list,
									customer.name,
									previewDate.posting_date,
									p.currency,
								)(item.stock_uom)?.price_list_rate
							: undefined;
					return {
						blocked: error.message,
						actual_qty,
						tracking,
						listRate:
							Number(amount) > 0 ? Number(amount) : undefined,
					};
				}
			}),
		};
	}
	let result;
	try {
		result = quote(meta, catalog, cart, reserved, new Date(now()));
		if (op === "offer") {
			const code = String(command.coupon || "")
				.trim()
				.toUpperCase();
			const offer_name = String(command.name || "");
			requireSale(
				summary.offers &&
					((code.length > 0 && code.length <= 100) ||
						summary.offers.some((o: Row) => o.name === offer_name)),
				"Select an offer or enter a coupon.",
			);
			const response = settings.promotions
				? await localOffer(
						settings,
						result.invoice,
						catalog,
						code,
						offer_name,
						sales,
						id,
						clock.posting_date,
					)
				: await review({
						invoice: result.invoice,
						code,
						offer_name,
					});
			check();
			requireSale(
				response?.offer?.name &&
					(code
						? response.offer.code === code
						: response.offer.name === offer_name),
				"Offer unavailable.",
			);
			if (response.offer.gift && !codes.has(response.offer.gift)) {
				for (const key of ["items", "stock"]) {
					const { rows } = await index.select(
						current,
						key,
						[response.offer.gift],
						check,
					);
					if (rows.length) catalog[key].push(rows[0]);
				}
			}
			cart.coupon = response.offer;
			result = quote(meta, catalog, cart, reserved, new Date(now()));
		}
		if (cart.order) {
			assertSource(cart.order, result.invoice);
			if (op === "pay") {
				const latest = await source("order", cart.order.name);
				check();
				assertSource(latest, result.invoice);
			}
		}
	} catch (error) {
		if (
			op === "read" &&
			error instanceof Error &&
			error.message.startsWith("Checkout:")
		)
			return { ...summary, blocked: error.message };
		throw error;
	}
	const { invoice, items, modes, reservations, options, warnings } = result;
	const display = {
		approvalItems: result.approvalItems,
		gifts: result.gifts,
		promotion: invoice.discount_amount,
		exchangeRate: invoice.conversion_rate,
		cashModes: modes.filter((m: string) => options.types.get(m) === "Cash"),
		doctype: invoice.doctype,
		warnings,
		credit: !cart.localCustomer && options.credit,
		partial: options.partial,
		precision: options.precision,
		items,
		modes,
		total: invoice.grand_total,
		net: invoice.net_total,
		tax: invoice.total_taxes_and_charges,
		list: invoice.selling_price_list,
		date: invoice.posting_date,
	};
	if (op === "read") return { ...summary, ...display };
	if (op === "exchange") {
		requireSale(
			summary.allowExchange &&
				!cart.coupon &&
				!result.approvalItems.length &&
				!parked.length &&
				!cart.order &&
				command.total === display.total &&
				command.date === display.date &&
				command.id === cart.id,
			"Verify your replacement cart and close parked drafts.",
		);
		const match = sales.find(
			(s: Row) =>
				s.own &&
				s.journal?.state === "submitted" &&
				s.invoice.posa_client_request_id === command.original,
		);
		const name = match?.journal?.erp;
		requireSale(
			name &&
				!match.exchange &&
				!sales.some(
					(s: Row) =>
						s.invoice.return_against === name ||
						s.exchange?.against === name,
				),
			"Original already returned or unavailable.",
		);
		validateScope(match.receipt, p);
		const local =
			settings.terminal_version >= 12 && command.offline === true;
		const remote = local
			? localReturnSource(
					match.receipt,
					name,
					sales,
					settings,
					new Date(now()),
				)
			: await source("return", name);
		check();
		const credit = cashReturn(
			match.receipt,
			remote,
			access.user,
			new Date(now()),
			settings.timezone,
		).invoice;
		invoice.posa_cashier = access.user;
		const account = display.cashModes.includes(command.mode)
			? catalog.payments[0].mapping[command.mode].account
			: null;
		const intent = exchangeIntent(
			credit,
			invoice,
			command.mode,
			account,
			options.precision,
			reservations,
		);
		requireSale(
			intent.difference === command.difference,
			"Exchange amount changed.",
		);
		return commit({ ...cart, exchange: { ...intent, local } });
	}
	// Resolve the amount against the newly priced UOM, then keep the existing
	// percentage cart format for drafts, older hosts and re-pricing.
	if (op === "edit" && command.unitDiscount !== undefined) {
		const index = cart.lines.findIndex((r: Row) => r.code === code);
		const row = cart.lines[index];
		requireSale(
			items[index].editable &&
				items[index].discount_amount === row.unitDiscount,
			"Discount per unit cannot be represented at this rate precision.",
		);
		row.discount = (row.unitDiscount / items[index].price_list_rate) * 100;
		delete row.unitDiscount;
	}
	if (op !== "pay") return commit(cart);
	requireSale(
		command.id === cart.id &&
			command.date === display.date &&
			command.total === display.total &&
			command.generation === id,
		"Quote changed. Review again.",
	);
	const credit = command.credit === true;
	requireSale(
		!cart.localCustomer || (!credit && !command.redemption),
		"Sync this customer before using credit or rewards.",
	);
	let payable = display.total;
	const redemption = command.redemption;
	if (redemption) {
		requireSale(
			!credit &&
				!cart.order &&
				invoice.doctype === "Sales Invoice" &&
				invoice.currency === meta.companyCurrency,
			"Use company currency and a regular sale for redemption.",
		);
		const { kind, amount } = redemption;
		requireSale(
			(kind === "loyalty" || kind === "gift") &&
				Number.isFinite(amount) &&
				round(amount, options.precision) === amount &&
				amount > 0 &&
				amount < display.total,
			"Invalid redemption or missing remaining payment.",
		);
		const fields = { customer: invoice.customer, code: redemption.code };
		const confirmed = await availableReward({
			meta,
			store,
			kind,
			fields,
			sales,
			now,
			check,
			online: redemption.offline ? null : () => reward(kind, fields),
		});
		check();
		requireSale(
			confirmed.currency === invoice.currency &&
				confirmed.customer === invoice.customer,
			"Redemption scope changed.",
		);
		if (kind === "gift") {
			requireSale(
				typeof redemption.code === "string" &&
					redemption.code.trim() &&
					amount <= confirmed.balance,
				"Check available gift card balance.",
			);
		} else {
			const points = redemption.points;
			requireSale(
				Number.isSafeInteger(points) &&
					points > 0 &&
					points <= confirmed.points &&
					round(points * confirmed.factor, options.precision) ===
						amount &&
					!!confirmed.program,
				"Loyalty balance changed. Check points again.",
			);
			Object.assign(invoice, {
				redeem_loyalty_points: 1,
				loyalty_points: points,
				loyalty_amount: amount,
				loyalty_program: confirmed.program,
			});
		}
		payable = round(display.total - amount, options.precision);
	}
	const entered = command.tenders ?? [
		{ mode: command.mode, amount: command.paid },
	];
	const cash =
		command.cashReceived === true && !credit && Array.isArray(entered)
			? cashSettlement(
					payable,
					entered,
					display.cashModes,
					options.precision,
				)
			: null;
	const settlement = settle(
		payable,
		cash?.applied ?? entered,
		credit,
		options,
		catalog.payments[0].mapping,
	);
	for (const payment of settlement.payments)
		Object.assign(payment, {
			base_amount: round(
				payment.amount * invoice.conversion_rate,
				options.precision,
			),
		});
	const data: Row = credit ? { is_credit_sale: 1 } : {};
	if (cart.localCustomer) data.terminal_customer = cart.localCustomer;
	if (redemption?.kind === "gift")
		data.gift_card_redemptions = [
			{ gift_card_code: redemption.code, amount: redemption.amount },
		];
	ensureInvoiceSubmissionIdentity(invoice, data);
	Object.assign(invoice, settlement, { posa_cashier: access.user });
	if (result.approvalItems.length || cart.coupon) {
		const reason = result.approvalItems.length
			? String(command.reason || "").trim()
			: "";
		if (result.approvalItems.length)
			requireSale(
				reason && reason.length <= 300,
				"Enter the supervisor override reason.",
			);
		const offlineSupervisor =
			!!reason &&
			access.supervisor === true &&
			settings.terminal_version >= 11;
		const code = cart.coupon?.code || "";
		const offer_name = cart.coupon?.name || "";
		const confirmed: Row = {};
		if (cart.coupon && settings.promotions)
			Object.assign(
				confirmed,
				await localOffer(
					settings,
					invoice,
					catalog,
					code,
					offer_name,
					sales,
					id,
					clock.posting_date,
				),
			);
		if (offlineSupervisor) {
			confirmed.supervisor = access.user;
			data.terminal_supervisor = true;
		}
		if (
			(reason && !offlineSupervisor) ||
			(cart.coupon && !settings.promotions)
		) {
			Object.assign(
				confirmed,
				await review({
					invoice,
					code: settings.promotions ? "" : code,
					offer_name: settings.promotions ? "" : offer_name,
					reason: offlineSupervisor ? "" : reason,
				}),
			);
		}
		check();
		if (cart.coupon) {
			requireSale(
				[
					"name",
					"amount",
					"code",
					"customer",
					"total",
					"coupon",
					"gift",
					"count",
					"scope",
					"kind",
				].every((key) => confirmed?.offer?.[key] === cart.coupon[key]),
				"Coupon or offer changed. Remove and reapply.",
			);
			data.terminal_offer = cart.coupon.name;
		}
		if (reason) {
			requireSale(
				confirmed?.supervisor === access.user,
				"The signed-in cashier must be an authorized supervisor.",
			);
			invoice.posa_below_cost_override = 1;
			invoice.posa_below_cost_override_reason = reason;
		}
	}
	const receipt = structuredClone(invoice);
	if (redemption?.offline) receipt.pendingReward = true;
	if (redemption?.kind === "gift") receipt.giftCardAmount = redemption.amount;
	delete receipt.posa_below_cost_override_reason;
	invoice._posa_offline_cashier_token = access.token;
	return commit(null, cart.id, {
		invoice,
		data,
		receipt,
		...(cash?.change
			? { cashChange: { received: cash.received, returned: cash.change } }
			: {}),
		scope,
		reservations,
		journal: {
			state: "pending",
			created: invoice._posa_offline_created_at,
		},
	});
}
