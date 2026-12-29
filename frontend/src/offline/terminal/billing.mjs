import { inventory } from "./records.mjs";
import {
	DEFAULT_WAREHOUSE,
	allocateFEFO,
	parseSerials,
	resolveBranch,
	resolveWarehouse,
	serialRegister,
	warehouseStock,
} from "./inventoryCore.mjs";
import { encodeCode39 } from "./code39.mjs";
import {
	formatMinor,
	giftCards,
	installmentSchedule,
	layaways,
	minorOf,
} from "./operations.mjs";
import { digitalPayload } from "./fbr.mjs";
import { advanceDue, parseOnlineOrders } from "./verticals.mjs";
import { effectivePermissions } from "./permissions.mjs";
const check = (ok, msg) => {
	if (!ok) throw Error("Standalone: " + msg);
};
function fixed(value, digits) {
	const text = String(value ?? "");
	check(
		/^\d+(\.\d+)?$/.test(text) &&
			(text.split(".")[1]?.length || 0) <= digits &&
			Number(text) <= 1e9,
		"Check amount or quantity precision.",
	);
	return Math.round(Number(text) * 10 ** digits);
}
function ratio(a, b, divisor) {
	const n = Number(
		(BigInt(a) * BigInt(b) + BigInt(divisor / 2)) / BigInt(divisor),
	);
	check(Number.isSafeInteger(n), "Amount too large.");
	return n;
}
const key = (...values) =>
	JSON.stringify(values.map((v) => String(v).toLowerCase()));
export function catalogue(
	entries,
	cfg,
	customer,
	stock = inventory(entries).Inventory,
) {
	const client = entries.find(
		(r) => r.kind === "Customers" && !r.erpDisabled && r.code === customer,
	);
	check(!customer || client, "Unknown customer.");
	const list = client?.list || cfg.priceList;
	const items = new Map(),
		rates = new Map(),
		balances = new Map();
	for (const r of stock) balances.set(key(r.item), r.quantity);
	for (const r of entries) {
		if (r.kind === "Items") items.set(key(r.code), r);
		if (r.kind === "Prices" && key(r.list) === key(list))
			rates.set(key(r.item, r.unit), r.rate);
	}
	const options = [];
	for (const u of entries) {
		if (!["Items", "Units"].includes(u.kind)) continue;
		const item = items.get(key(u.item || u.code));
		if (item.erpDisabled) continue;
		const rate = rates.get(key(item.code, u.unit));
		if (rate != null)
			options.push({
				item: item.code,
				name: item.name,
				category: item.category || "",
				barcode: u.barcode,
				unit: u.unit,
				base: item.unit,
				factor: u.factor || "1",
				available: balances.get(key(item.code)),
				serialTracked: item.serialTracked === "Yes",
				rate,
			});
	}
	const byUnit = new Map(),
		byBarcode = new Map();
	for (const option of options) {
		byUnit.set(key(option.item, option.unit), option);
		if (option.barcode && !byBarcode.has(option.barcode))
			byBarcode.set(option.barcode, option);
	}
	return {
		options,
		byUnit,
		byBarcode,
		list,
		customer: client?.name || cfg.customer,
		customerCode: client?.code || "",
	};
}
function checkLines(lines) {
	check(
		Array.isArray(lines) &&
			lines.length &&
			lines.length <= 500 &&
			lines.every((line) => typeof line?.item === "string"),
		"Add 1–500 items.",
	);
}
// extras: { promotion, loyaltyBalance } resolved by bill() from the
// book; the UI passes the same shape so preview and posting agree.
// A promotion replaces the manual discount (never stacks); loyalty
// redemption is an extra discount before tax, capped at the amount
// left after discount, and posts through Discount Allowed.
export function quote(catalog, cfg, input, extras = {}) {
	const p = cfg.precision,
		scale = 10 ** p;
	checkLines(input.lines);
	const prices =
		catalog.byUnit ??
		new Map(catalog.options.map((r) => [key(r.item, r.unit), r]));
	let gross = 0;
	const lines = input.lines.map((row) => {
		const option = prices.get(key(row.item, row.unit));
		check(option, "Check item and price list.");
		const qty = fixed(row.quantity, 6);
		const product = BigInt(qty) * BigInt(fixed(option.factor, 6));
		const base = Number(product / 1000000n);
		check(
			qty > 0 && product % 1000000n === 0n && Number.isSafeInteger(base),
			"Check base quantity.",
		);
		const amount = ratio(qty, fixed(option.rate, p), 1000000);
		gross += amount;
		check(Number.isSafeInteger(gross), "Total too large.");
		return {
			item: option.item,
			name: option.name,
			unit: option.unit,
			quantity: qty / 1e6,
			received: base / 1e6,
			rate: option.rate,
			amount: amount / scale,
		};
	});
	let discount = input.percent
		? ratio(gross, fixed(input.discount, 2), 10000)
		: fixed(input.discount, p);
	let promotionName = "";
	if (extras.promotion) {
		const promo = extras.promotion;
		check(
			gross >= fixed(promo.minSubtotal || "0", p),
			"Promotion needs a higher subtotal.",
		);
		discount =
			promo.type === "percent"
				? ratio(gross, fixed(promo.value, 2), 10000)
				: Math.min(gross, fixed(promo.value, p));
		promotionName = promo.name;
	}
	const taxRate = fixed(input.tax, 2);
	check(
		discount <= gross &&
			taxRate <= 10000 &&
			(!input.percent || Number(input.discount) <= 100),
		"Check discount and tax.",
	);
	let loyaltyRedeemed = 0,
		loyaltyAmount = 0;
	if (cfg.loyaltyEnabled && Number(input.loyaltyRedeem) > 0) {
		check(catalog.customerCode, "Select a customer for loyalty points.");
		loyaltyRedeemed = Math.floor(Number(input.loyaltyRedeem));
		check(
			Number.isSafeInteger(loyaltyRedeemed) &&
				loyaltyRedeemed <= (extras.loyaltyBalance || 0),
			"Not enough loyalty points.",
		);
		loyaltyAmount = Math.min(
			gross - discount,
			Math.round(
				loyaltyRedeemed * Number(cfg.loyaltyPointValue || 0) * scale,
			),
		);
		check(loyaltyAmount > 0, "Loyalty points have no value.");
		discount += loyaltyAmount;
	}
	const tax = ratio(gross - discount, taxRate, 10000);
	const total = gross - discount + tax;
	check(total <= 1e9 * scale, "Invoice too large.");
	const bank = fixed(input.bank, p);
	check((!bank || cfg.bank) && bank <= total, "Check second payment.");
	// Stored-value components: a gift card redemption and/or a
	// layaway deposit already held. Both reduce the cash due but
	// are not cash movement (the money arrived when the card was
	// issued / the deposit was taken).
	const gift = fixed(input.gift || "0", p);
	const layawayAmount = fixed(input.layawayAmount || "0", p);
	check(
		bank + gift + layawayAmount <= total,
		"Gift card / layaway amount exceeds the sale total.",
	);
	check(!gift || input.giftCard, "Enter the gift card code.");
	check(!layawayAmount || input.layawayRef, "Select the layaway.");
	const due = total - bank - gift - layawayAmount;
	const cash = input.cash === "" ? due : fixed(input.cash, p);
	return {
		lines,
		customer: catalog.customer,
		customerCode: catalog.customerCode,
		list: catalog.list,
		gross: gross / scale,
		discount: discount / scale,
		promotion: promotionName,
		loyaltyRedeemed,
		loyaltyAmount: loyaltyAmount / scale,
		loyaltyEarned:
			cfg.loyaltyEnabled && catalog.customerCode
				? Math.floor(
						(total / scale / 100) *
							Number(cfg.loyaltyPointsPer100 || 0),
					)
				: 0,
		tax: tax / scale,
		taxRate: taxRate / 100,
		total: total / scale,
		cashMethod: cfg.cash,
		bankMethod: cfg.bank,
		bank: bank / scale,
		gift: gift / scale,
		giftCard: gift ? String(input.giftCard) : "",
		layawayAmount: layawayAmount / scale,
		layawayRef: layawayAmount ? String(input.layawayRef) : "",
		cash: cash / scale,
		due: due / scale,
		change: (cash - due) / scale,
	};
}
export function refund(book, input, user, now, cfg) {
	// Per-user matrix wins; a cashier without a stored matrix keeps
	// following the cashierCanRefund store setting exactly.
	check(
		effectivePermissions(user, cfg).refund,
		"Administrator access required.",
	);
	const original = book.entries.find(
		(r) => r.kind === "Sale" && r.reference === input.original,
	);
	check(original, "Select an original sale.");
	const reason = String(input.reason || "").trim();
	check(
		reason && reason.length <= 120 && !/\p{Cc}/u.test(reason),
		"Enter a return reason.",
	);
	check(
		Array.isArray(input.quantities) &&
			input.quantities.length === original.lines.length,
		"Check return lines.",
	);
	const previous = book.entries.filter(
		(r) => r.kind === "Return" && r.original === original.reference,
	);
	const scale = 10 ** original.precision;
	const minor = (n) => Math.round(n * scale);
	const share = (amount, part, whole) =>
		whole
			? Number(
					(BigInt(amount) * BigInt(part) + BigInt(whole) / 2n) /
						BigInt(whole),
				)
			: 0;
	const lines = [];
	let gross = 0;
	for (const [i, l] of original.lines.entries()) {
		const qty = fixed(input.quantities[i] || 0, 6);
		if (!qty) continue;
		const sold = fixed(l.quantity, 6);
		const before = previous
			.flatMap((r) => r.lines)
			.filter((x) => x.index === i)
			.reduce((n, x) => n + fixed(x.quantity, 6), 0);
		check(
			before + qty <= sold,
			"Return exceeds remaining quantity on line " + (i + 1),
		);
		const base = BigInt(Math.round(l.received * 1e6)) * BigInt(qty);
		check(
			base % BigInt(sold) === 0n,
			"Return quantity exceeds base precision.",
		);
		const amount =
			share(minor(l.amount), before + qty, sold) -
			share(minor(l.amount), before, sold);
		gross += amount;
		const returnedBase = Number(base / BigInt(sold)) / 1e6;
		const line = {
			...l,
			index: i,
			quantity: qty / 1e6,
			received: returnedBase,
			amount: amount / scale,
		};
		// Batch/serial identity travels back into stock: take the next
		// slice of the original allocation that earlier returns have
		// not already brought back.
		if (Array.isArray(l.batches) && l.batches.length) {
			let skip = previous
				.flatMap((r) => r.lines)
				.filter((x) => x.index === i)
				.reduce((n, x) => n + Math.round(x.received * 1e6), 0);
			let take = Math.round(returnedBase * 1e6);
			const batches = [];
			for (const part of l.batches) {
				let partMicro = Math.round(part.quantity * 1e6);
				const skipped = Math.min(skip, partMicro);
				skip -= skipped;
				partMicro -= skipped;
				const used = Math.min(take, partMicro);
				if (used > 0)
					batches.push({
						batch: part.batch,
						expiry: part.expiry,
						quantity: used / 1e6,
					});
				take -= used;
				if (!take) break;
			}
			line.batches = batches;
		}
		if (Array.isArray(l.serials) && l.serials.length) {
			const alreadyBack = new Set(
				previous
					.flatMap((r) => r.lines)
					.filter((x) => x.index === i)
					.flatMap((x) => parseSerials(x.serials))
					.map((x) => x.toLowerCase()),
			);
			line.serials = l.serials
				.filter((x) => !alreadyBack.has(String(x).toLowerCase()))
				.slice(0, Math.round(returnedBase));
		}
		lines.push(line);
	}
	check(lines.length, "Enter a return quantity.");
	const sum = (field) => previous.reduce((n, r) => n + minor(r[field]), 0);
	const cumulative = sum("gross") + gross;
	const discount =
		share(minor(original.discount), cumulative, minor(original.gross)) -
		sum("discount");
	const tax =
		share(minor(original.tax), cumulative, minor(original.gross)) -
		sum("tax");
	const total = gross - discount + tax;
	const bank =
		share(
			minor(original.bank),
			sum("total") + total,
			minor(original.total),
		) - sum("bank");
	const balance =
		share(
			minor(original.balance || 0),
			sum("total") + total,
			minor(original.total),
		) - sum("balance");
	// Stored value goes back where it came from: the gift card
	// balance is restored and the layaway deposit is re-held, in
	// the same proportion as the refund.
	const gift =
		share(
			minor(original.gift || 0),
			sum("total") + total,
			minor(original.total),
		) - sum("gift");
	const layawayAmount =
		share(
			minor(original.layawayAmount || 0),
			sum("total") + total,
			minor(original.total),
		) - sum("layawayAmount");
	const date = new Intl.DateTimeFormat("sv-SE", {
		timeZone: cfg.timezone,
	}).format(new Date(now));
	check(date >= original.date, "Check terminal date.");
	return {
		...original,
		lines,
		kind: "Return",
		original: original.reference,
		reference: "R-" + (book.revision + 1),
		reason,
		date,
		created: now,
		cashier: user.name,
		by: user.id,
		gross: gross / scale,
		discount: discount / scale,
		tax: tax / scale,
		total: total / scale,
		cash: (total - bank - gift - layawayAmount) / scale,
		due: (total - bank - gift - layawayAmount) / scale,
		bank: bank / scale,
		gift: gift / scale,
		layawayAmount: layawayAmount / scale,
		balance: balance / scale,
		change: 0,
		// Loyalty reverses with the refund share: earned points are
		// clawed back and redeemed points are given back.
		loyaltyEarned:
			-share(
				Number(original.loyaltyEarned || 0),
				cumulative,
				minor(original.gross),
			) + previous.reduce((n, r) => n - Number(r.loyaltyEarned || 0), 0),
		loyaltyRedeemed:
			-share(
				Number(original.loyaltyRedeemed || 0),
				cumulative,
				minor(original.gross),
			) +
			previous.reduce((n, r) => n - Number(r.loyaltyRedeemed || 0), 0),
		loyaltyAmount:
			(share(
				minor(original.loyaltyAmount || 0),
				cumulative,
				minor(original.gross),
			) -
				sum("loyaltyAmount")) /
			scale,
	};
}
// Outstanding khata balance per customer code: opening balance plus
// credit-sale balances, minus return-cancelled credit and Payments.
export function customerBalances(entries, precision) {
	const scale = 10 ** precision;
	const units = (n) => Math.round(Number(n || 0) * scale);
	const balances = {};
	const add = (code, amount) => {
		if (code) balances[code] = (balances[code] || 0) + amount;
	};
	const layawayApplied = new Map();
	for (const r of entries)
		if ((r.kind === "Sale" || r.kind === "Return") && r.layawayRef)
			layawayApplied.set(
				r.layawayRef,
				(layawayApplied.get(r.layawayRef) || 0) +
					(r.kind === "Sale" ? 1 : -1) * units(r.layawayAmount),
			);
	for (const r of entries) {
		if (r.kind === "Customers") add(r.code, units(r.openingBalance));
		else if (r.kind === "Sale") add(r.customerCode, units(r.balance));
		else if (r.kind === "Return") add(r.customerCode, -units(r.balance));
		else if (r.kind === "Payments" && r.partyType === "Customer")
			add(r.party, -units(r.amount));
		else if (
			r.kind === "Rentals" &&
			r.status === "Returned" &&
			r.payMethod === "Credit"
		)
			add(r.customer, units(r.extraDue));
		else if (
			r.kind === "Layaway" &&
			r.resolution === "Credit" &&
			["Cancelled", "Completed"].includes(r.status)
		)
			// Cancelled: whole deposit becomes credit. Completed:
			// only the excess over what the sale spent.
			add(
				r.customer,
				-(
					units(r.deposit) -
					(r.status === "Completed"
						? layawayApplied.get(r.reference) || 0
						: 0)
				),
			);
	}
	for (const code of Object.keys(balances)) balances[code] /= scale;
	return balances;
}
// Loyalty points per customer code, derived from sales and returns
// (return entries carry negative earned/redeemed shares).
export function loyaltyBalances(entries) {
	const balances = {};
	for (const r of entries) {
		if (!["Sale", "Return"].includes(r.kind) || !r.customerCode) continue;
		balances[r.customerCode] =
			(balances[r.customerCode] || 0) +
			Number(r.loyaltyEarned || 0) -
			Number(r.loyaltyRedeemed || 0);
	}
	return balances;
}
export function bill(book, data, state, user, now) {
	const cfg = state.settings;
	if (
		!data.sale &&
		!data.refund &&
		!data.quote &&
		!data.quoteStatus &&
		!data.customerSave &&
		!data.giftIssue &&
		!data.layawayCreate &&
		!data.layawayCancel &&
		!data.deliveryCreate &&
		!data.installmentCreate &&
		!data.jobComplete &&
		!data.recurringGenerate &&
		!data.onlineImport
	)
		return {
			entries: book.entries.filter((r) =>
				[
					"Items",
					"Units",
					"Customers",
					"Prices",
					"Quotes",
					"Promotions",
					"Warehouses",
					"Branches",
					"GiftCards",
					"Installments",
					"Layaway",
					"Delivery",
					"DigitalInvoices",
				].includes(r.kind),
			),
			loyaltyBalances: loyaltyBalances(book.entries),
			balances: inventory(book.entries).Inventory,
			history: book.entries.filter(
				(r) =>
					["Sale", "Return"].includes(r.kind) &&
					(user.role === "admin" || r.by === user.id),
			),
			revision: book.revision,
			shift: !!drawer(book, cfg).active,
			customerBalances: customerBalances(book.entries, cfg.precision),
		};
	check(
		data.revision === book.revision,
		"Register changed. Reload and check receipts before retrying.",
	);

	// Phase 4C billing actions available to any unlocked user
	// (cashier included), each validated here and written in the
	// same book revision as a sale: quick customer add/edit (the
	// records op stays admin-only), gift card issue, layaway hold /
	// cancel, delivery order and installment plan creation.
	const actionDate = new Intl.DateTimeFormat("sv-SE", {
		timeZone: cfg.timezone,
	}).format(new Date(now));
	const finish = (entries, extra = {}) => ({
		entries,
		company: state.id,
		revision: book.revision + 1,
		...extra,
	});
	const cleanText = (value, field, max = 120) => {
		const text = String(value ?? "").trim();
		check(
			text.length <= max && !/\p{Cc}/u.test(text),
			"Check " + field + ".",
		);
		return text;
	};
	const paymentMethod = (value) => {
		const method = cleanText(value || cfg.cash, "payment method", 80);
		check([cfg.cash, cfg.bank].includes(method), "Unknown payment method.");
		return method;
	};
	if (data.customerSave) {
		const input = data.customerSave;
		const name = cleanText(input.name, "customer name");
		check(Boolean(name), "Enter the customer name.");
		const phone = cleanText(input.phone, "phone", 40);
		const address = cleanText(input.address, "address", 200);
		const existing = input.code
			? book.entries.find(
					(r) => r.kind === "Customers" && r.code === input.code,
				)
			: null;
		check(!input.code || existing, "Unknown customer.");
		let code = existing?.code || "";
		if (!code) {
			// Deterministic unique code; cashiers never type codes.
			let n = book.revision + 1;
			do {
				code = "CUST-" + n++;
			} while (
				book.entries.some(
					(r) =>
						r.kind === "Customers" &&
						r.code.toLowerCase() === code.toLowerCase(),
				)
			);
		}
		// Price list, credit limit, opening balance and tax ID are
		// admin-controlled: a quick edit preserves them untouched.
		const row = {
			kind: "Customers",
			code,
			name,
			phone,
			list: existing?.list || cfg.priceList,
			address: address || existing?.address || "",
			creditLimit: existing?.creditLimit || "",
			openingBalance: existing?.openingBalance || "",
			taxId: existing?.taxId || "",
			birthday: existing?.birthday || "",
			anniversary: existing?.anniversary || "",
			by: user.id,
			created: now,
		};
		if (existing?.erpDisabled) row.erpDisabled = true;
		const entries = existing
			? book.entries.map((r) => (r === existing ? row : r))
			: [...book.entries, row];
		return finish(entries, { customer: row });
	}
	if (data.giftIssue) {
		const input = data.giftIssue;
		const amount = fixed(input.amount, cfg.precision);
		check(amount > 0, "Enter the gift card amount.");
		const customer = cleanText(input.customer, "customer", 80);
		check(
			!customer ||
				book.entries.some(
					(r) => r.kind === "Customers" && r.code === customer,
				),
			"Unknown customer.",
		);
		const expiry = cleanText(input.expiry, "expiry", 10);
		check(
			!expiry ||
				(/^\d{4}-\d\d-\d\d$/.test(expiry) &&
					new Date(expiry).toISOString().startsWith(expiry)),
			"Invalid expiry date.",
		);
		let code = cleanText(input.code, "gift card code", 60);
		if (!code) {
			let n = book.revision + 1;
			do {
				code = "GC-" + n++;
			} while (
				book.entries.some(
					(r) =>
						r.kind === "GiftCards" &&
						r.code.toLowerCase() === code.toLowerCase(),
				)
			);
		}
		check(
			!book.entries.some(
				(r) =>
					r.kind === "GiftCards" &&
					r.code.toLowerCase() === code.toLowerCase(),
			),
			"Gift card code already exists.",
		);
		const row = {
			kind: "GiftCards",
			code,
			date: actionDate,
			amount: formatMinor(BigInt(amount), cfg.precision),
			method: paymentMethod(input.method),
			customer,
			expiry,
			status: "Active",
			by: user.id,
			created: now,
		};
		return finish([...book.entries, row], { giftCard: row });
	}
	if (data.layawayCreate) {
		const input = data.layawayCreate;
		checkLines(input.lines);
		check(Boolean(input.customer), "Select a customer for layaway.");
		const requested = new Set(
			input.lines.map((line) => String(line.item).toLowerCase()),
		);
		const subset = book.entries.filter((row) => {
			if (row.kind === "Customers") return row.code === input.customer;
			if (row.kind === "Items")
				return requested.has(row.code.toLowerCase());
			return (
				(row.kind === "Prices" || row.kind === "Units") &&
				requested.has(row.item.toLowerCase())
			);
		});
		const priced = quote(catalogue(subset, cfg, input.customer, []), cfg, {
			...input,
			discount: input.discount || "0",
			percent: !!input.percent,
			tax: input.tax || "0",
			cash: "",
			bank: "0",
			gift: "0",
			layawayAmount: "0",
			loyaltyRedeem: 0,
		});
		const deposit = fixed(input.deposit, cfg.precision);
		check(deposit > 0, "Enter the layaway deposit.");
		check(
			deposit <= Math.round(priced.total * 10 ** cfg.precision),
			"Deposit cannot exceed the layaway total.",
		);
		const row = {
			kind: "Layaway",
			reference: "LAY-" + (book.revision + 1),
			date: actionDate,
			customer: priced.customerCode,
			deposit: formatMinor(BigInt(deposit), cfg.precision),
			method: paymentMethod(input.method),
			total: formatMinor(
				BigInt(Math.round(priced.total * 10 ** cfg.precision)),
				cfg.precision,
			),
			status: "Active",
			data: JSON.stringify({
				lines: input.lines,
				discount: input.discount || "0",
				percent: !!input.percent,
				tax: input.tax || "0",
				customerName: priced.customer,
			}),
			resolution: "",
			resolutionDate: "",
			resolutionMethod: "",
			by: user.id,
			created: now,
		};
		return finish([...book.entries, row], { layaway: row });
	}
	if (data.layawayCancel) {
		check(
			user.role === "admin",
			"Administrator access required to cancel a layaway.",
		);
		const input = data.layawayCancel;
		const existing = book.entries.find(
			(r) => r.kind === "Layaway" && r.reference === input.reference,
		);
		check(existing?.status === "Active", "Select an active layaway.");
		check(
			["Refund", "Credit"].includes(input.resolution),
			"Choose Refund or Credit for the deposit.",
		);
		const row = {
			...existing,
			status: "Cancelled",
			resolution: input.resolution,
			resolutionDate: actionDate,
			resolutionMethod:
				input.resolution === "Refund"
					? paymentMethod(input.method)
					: "",
		};
		return finish(
			book.entries.map((r) => (r === existing ? row : r)),
			{ layaway: row },
		);
	}
	if (data.deliveryCreate) {
		const input = data.deliveryCreate;
		const sale = book.entries.find(
			(r) => r.kind === "Sale" && r.reference === input.saleRef,
		);
		check(Boolean(sale), "Select a sale for delivery.");
		const address = cleanText(input.address, "delivery address", 200);
		check(Boolean(address), "Enter the delivery address.");
		const charges = fixed(input.charges || "0", cfg.precision);
		const row = {
			kind: "Delivery",
			reference: "DL-" + (book.revision + 1),
			date: actionDate,
			saleRef: sale.reference,
			customer:
				cleanText(input.customer, "customer", 80) || sale.customer,
			address,
			rider: cleanText(input.rider, "rider", 80),
			charges: formatMinor(BigInt(charges), cfg.precision),
			method: paymentMethod(input.method),
			status: "Pending",
			remarks: cleanText(input.remarks, "remarks"),
			statusDate: "",
			by: user.id,
			created: now,
		};
		return finish([...book.entries, row], { delivery: row });
	}
	if (data.installmentCreate) {
		const input = data.installmentCreate;
		const sale = book.entries.find(
			(r) => r.kind === "Sale" && r.reference === input.saleRef,
		);
		check(Boolean(sale), "Select a credit sale for the installment plan.");
		const balance = minorOf(sale.balance, cfg.precision);
		check(balance > 0n, "This sale has no udhaar balance to plan.");
		const planned = book.entries
			.filter(
				(r) =>
					r.kind === "Installments" &&
					r.saleRef === sale.reference &&
					r.status !== "Cancelled",
			)
			.reduce((sum, r) => sum + minorOf(r.total, cfg.precision), 0n);
		check(
			planned < balance,
			"Installment plans already cover this sale balance.",
		);
		const count = Number(input.count);
		check(
			Number.isInteger(count) && count >= 2 && count <= 60,
			"Choose 2 to 60 installments.",
		);
		check(
			["Weekly", "Monthly"].includes(input.frequency),
			"Choose Weekly or Monthly.",
		);
		const firstDue = cleanText(input.firstDue, "first due date", 10);
		check(
			/^\d{4}-\d\d-\d\d$/.test(firstDue) &&
				new Date(firstDue).toISOString().startsWith(firstDue),
			"Invalid first due date.",
		);
		const total = balance - planned;
		const row = {
			kind: "Installments",
			reference: "QIST-" + (book.revision + 1),
			date: actionDate,
			customer: sale.customerCode,
			saleRef: sale.reference,
			total: formatMinor(total, cfg.precision),
			count: String(count),
			frequency: input.frequency,
			firstDue,
			status: "Active",
			data: JSON.stringify(
				installmentSchedule(
					total,
					count,
					input.frequency,
					firstDue,
					cfg.precision,
				),
			),
			by: user.id,
			created: now,
		};
		return finish([...book.entries, row], { plan: row });
	}
	// Phase 4E vertical actions: completing a repair job, generating
	// a due recurring invoice and importing online orders. Each
	// appends ordinary Sale entries (tagged serviceRef /
	// recurringRef / onlineOrderId) in the same book write as the
	// register update, so khata, drawer, stock and journal all move
	// together and a retry can never double-post.
	const profileSnapshot = () => ({
		phone: cfg.phone || "",
		address: cfg.address || "",
		taxId: cfg.taxId || "",
		receiptHeader: cfg.receiptHeader || "",
		receiptFooter: cfg.receiptFooter || "",
		returnPolicy: cfg.returnPolicy || "",
		taxName: cfg.taxName || "Tax",
		paperWidth: cfg.paperWidth || "80",
		showCustomerOnReceipt: cfg.showCustomerOnReceipt !== false,
		showCashierOnReceipt: cfg.showCashierOnReceipt !== false,
		currencySymbol: cfg.currencySymbol || "",
		receiptDesign: cfg.receiptDesign || "classic",
		receiptFontSize: cfg.receiptFontSize || "normal",
		showInvoiceBarcode: cfg.showInvoiceBarcode === true,
		receiptLogoText: cfg.receiptLogoText || "",
		digitalMode: cfg.digitalMode || "off",
		digitalPosId: cfg.digitalPosId || "",
	});
	let saleSeq = 0;
	const makeSale = ({
		customer,
		lines,
		grossMinor,
		cashMinor = 0n,
		bankMinor = 0n,
		balanceMinor = 0n,
		tags = {},
	}) => {
		const scale = 10 ** cfg.precision;
		const num = (minor) => Number(minor) / scale;
		return {
			lines,
			customer: customer?.name || cfg.customer,
			customerCode: customer?.code || "",
			list: customer?.list || cfg.priceList,
			gross: num(grossMinor),
			discount: 0,
			promotion: "",
			loyaltyRedeemed: 0,
			loyaltyAmount: 0,
			loyaltyEarned: 0,
			tax: 0,
			taxRate: 0,
			total: num(grossMinor),
			cashMethod: cfg.cash,
			bankMethod: cfg.bank,
			bank: num(bankMinor),
			gift: 0,
			giftCard: "",
			layawayAmount: 0,
			layawayRef: "",
			cash: num(cashMinor),
			// due - balance is the cash part in summary/accounting.
			due: num(cashMinor + balanceMinor),
			change: 0,
			kind: "Sale",
			credit: balanceMinor > 0n,
			balance: num(balanceMinor),
			reference:
				(cfg.invoicePrefix || "S") +
				"-" +
				(book.revision + 1 + saleSeq++),
			by: user.id,
			cashier: user.name,
			created: now,
			date: actionDate,
			company: cfg.company,
			warehouse: cfg.warehouse,
			stockWarehouse: cfg.defaultWarehouse || DEFAULT_WAREHOUSE,
			branch: cfg.defaultBranch || "",
			currency: cfg.currency,
			precision: cfg.precision,
			profile: profileSnapshot(),
			...tags,
		};
	};
	const customerRow = (code) =>
		book.entries.find((r) => r.kind === "Customers" && r.code === code);
	if (data.jobComplete) {
		const input = data.jobComplete;
		const job = book.entries.find(
			(r) => r.kind === "JobCards" && r.reference === input.reference,
		);
		check(Boolean(job), "Job card not found.");
		check(
			!job.saleRef,
			"This job is already invoiced (" + job.saleRef + ").",
		);
		check(
			!["Delivered", "Cancelled"].includes(job.status),
			"This job is already " + job.status.toLowerCase() + ".",
		);
		const charges = minorOf(
			input.charges ?? job.charges ?? job.estimate,
			cfg.precision,
		);
		check(charges >= 0n, "Check the job charges.");
		const method = cleanText(
			input.method || cfg.cash,
			"payment method",
			80,
		);
		check(
			[cfg.cash, cfg.bank, "Credit"].includes(method),
			"Unknown payment method.",
		);
		const customer = customerRow(job.customer);
		check(Boolean(customer), "Unknown customer.");
		const receipt = makeSale({
			customer,
			lines: [],
			grossMinor: charges,
			cashMinor: method === cfg.cash ? charges : 0n,
			bankMinor: method === cfg.bank ? charges : 0n,
			balanceMinor: method === "Credit" ? charges : 0n,
			tags: { serviceRef: job.reference },
		});
		const updated = {
			...job,
			status: "Delivered",
			charges: formatMinor(charges, cfg.precision),
			parts: cleanText(input.parts ?? job.parts, "parts", 120),
			saleRef: receipt.reference,
			payMethod: method,
			statusDate: actionDate,
		};
		return finish(
			[...book.entries.map((r) => (r === job ? updated : r)), receipt],
			{ receipt, job: updated },
		);
	}
	if (data.recurringGenerate) {
		const input = data.recurringGenerate;
		const template = book.entries.find(
			(r) => r.kind === "Recurring" && r.reference === input.reference,
		);
		check(Boolean(template), "Recurring template not found.");
		check(template.status === "Active", "This subscription is paused.");
		check(
			template.nextDue <= actionDate,
			"Next invoice is not due until " + template.nextDue + ".",
		);
		check(
			!book.entries.some(
				(r) =>
					r.kind === "Sale" &&
					r.recurringRef === template.reference &&
					r.recurringPeriod === template.nextDue,
			),
			"Invoice already generated for " + template.nextDue + ".",
		);
		const customer = customerRow(template.customer);
		check(Boolean(customer), "Unknown customer.");
		let lines = [];
		try {
			lines = JSON.parse(template.data || "[]");
		} catch {
			lines = [];
		}
		let saleLines = [],
			grossMinor;
		if (Array.isArray(lines) && lines.length) {
			// Price item templates from the customer's price list,
			// exactly like a billing sale; stock is deducted.
			const requested = new Set(
				lines.map((l) => String(l.item).toLowerCase()),
			);
			const subset = book.entries.filter((row) => {
				if (row.kind === "Customers")
					return row.code === template.customer;
				if (row.kind === "Items")
					return requested.has(row.code.toLowerCase());
				return (
					(row.kind === "Prices" || row.kind === "Units") &&
					requested.has(row.item.toLowerCase())
				);
			});
			const priced = quote(
				catalogue(subset, cfg, template.customer, []),
				cfg,
				{
					lines,
					discount: "0",
					percent: false,
					tax: "0",
					cash: "",
					bank: "0",
					gift: "0",
					layawayAmount: "0",
					loyaltyRedeem: 0,
				},
			);
			saleLines = priced.lines;
			grossMinor = minorOf(priced.total, cfg.precision);
		} else {
			grossMinor = minorOf(template.amount, cfg.precision);
			check(grossMinor > 0n, "Check the recurring amount.");
		}
		const receipt = makeSale({
			customer,
			lines: saleLines,
			grossMinor,
			balanceMinor: grossMinor,
			tags: {
				recurringRef: template.reference,
				recurringPeriod: template.nextDue,
				description: template.description || "",
			},
		});
		const updated = {
			...template,
			lastGenerated: template.nextDue,
			nextDue: advanceDue(template.nextDue, template.cycle),
		};
		const entries = [
			...book.entries.map((r) => (r === template ? updated : r)),
			receipt,
		];
		inventory(
			entries,
			cfg.allowNegativeStock === true,
			book.entries.length,
		);
		return finish(entries, { receipt, recurring: updated });
	}
	if (data.onlineImport) {
		const input = data.onlineImport;
		const text = String(input.csv ?? "");
		check(text.length <= 2000000, "Maximum file size is 2 MB.");
		const orders = parseOnlineOrders(text);
		check(orders.length <= 1000, "Import at most 1000 orders at a time.");
		const existing = new Set(
			book.entries
				.filter((r) => r.kind === "Sale" && r.onlineOrderId)
				.map((r) => String(r.onlineOrderId).toLowerCase()),
		);
		const items = new Map(
			book.entries
				.filter((r) => r.kind === "Items")
				.map((r) => [r.code.toLowerCase(), r]),
		);
		const entries = [...book.entries];
		const imported = [],
			skipped = [];
		for (const order of orders) {
			if (existing.has(order.id.toLowerCase())) {
				skipped.push(order.id);
				continue;
			}
			// Match the buyer by phone, then name (only when no phone
			// was given); otherwise create a customer so the sale has
			// a party — never merge two buyers who share a name.
			let customer = entries.find(
				(r) =>
					r.kind === "Customers" &&
					((order.phone && r.phone === order.phone) ||
						(!order.phone &&
							order.customer &&
							r.name.toLowerCase() ===
								order.customer.toLowerCase())),
			);
			if (!customer && order.customer) {
				let n = book.revision + 1 + entries.length;
				let code;
				do {
					code = "ONLINE-" + n++;
				} while (
					entries.some(
						(r) =>
							r.kind === "Customers" &&
							r.code.toLowerCase() === code.toLowerCase(),
					)
				);
				customer = {
					kind: "Customers",
					code,
					name: cleanText(order.customer, "customer name"),
					phone: cleanText(order.phone, "phone", 40),
					list: cfg.priceList,
					address: "",
					creditLimit: "",
					openingBalance: "",
					taxId: "",
					birthday: "",
					anniversary: "",
					by: user.id,
					created: now,
				};
				entries.push(customer);
			}
			let grossMinor = 0n;
			const saleLines = order.lines.map((line) => {
				const item = items.get(line.sku.toLowerCase());
				check(
					Boolean(item),
					"Unknown SKU " + line.sku + " in order " + order.id + ".",
				);
				const qtyMicro = BigInt(
					Math.round(Number(line.quantity) * 1e6),
				);
				const amountMinor =
					(qtyMicro * minorOf(line.price, cfg.precision) + 500000n) /
					1000000n;
				grossMinor += amountMinor;
				return {
					item: item.code,
					name: item.name,
					unit: item.unit,
					quantity: Number(line.quantity),
					received: Number(line.quantity),
					rate: line.price,
					amount: Number(amountMinor) / 10 ** cfg.precision,
				};
			});
			const receipt = makeSale({
				customer,
				lines: saleLines,
				grossMinor,
				bankMinor: grossMinor,
				tags: { onlineOrderId: order.id },
			});
			// Online payment settles to Bank; due stays 0 so the
			// drawer never expects cash for it.
			receipt.due = 0;
			receipt.cash = 0;
			entries.push(receipt);
			imported.push(order.id);
		}
		inventory(
			entries,
			cfg.allowNegativeStock === true,
			book.entries.length,
		);
		return finish(entries, {
			onlineImport: { imported, skipped },
			receipt: entries
				.filter(
					(r) =>
						r.kind === "Sale" && imported.includes(r.onlineOrderId),
				)
				.at(-1),
		});
	}
	if (data.quote || data.quoteStatus) {
		const date = new Intl.DateTimeFormat("sv-SE", {
			timeZone: cfg.timezone,
		}).format(new Date(now));
		if (data.quoteStatus) {
			const { reference, status } = data.quoteStatus;
			check(
				["Converted", "Expired", "Cancelled"].includes(status),
				"Choose a quote status.",
			);
			let found = false;
			const entries = book.entries.map((r) => {
				if (r.kind === "Quotes" && r.reference === reference) {
					found = true;
					return { ...r, status };
				}
				return r;
			});
			check(found, "Quote not found.");
			return {
				entries,
				company: state.id,
				revision: book.revision + 1,
				quote: true,
			};
		}
		const input = data.quote;
		checkLines(input.lines);
		const requestedQ = new Set(
			input.lines.map((line) => String(line.item).toLowerCase()),
		);
		const subsetQ = book.entries.filter((row) => {
			if (row.kind === "Customers") return row.code === input.customer;
			if (row.kind === "Items")
				return requestedQ.has(row.code.toLowerCase());
			return (
				(row.kind === "Prices" || row.kind === "Units") &&
				requestedQ.has(row.item.toLowerCase())
			);
		});
		const priced = quote(catalogue(subsetQ, cfg, input.customer, []), cfg, {
			...input,
			cash: "",
			bank: "0",
			loyaltyRedeem: 0,
		});
		const entry = {
			kind: "Quotes",
			reference: "Q-" + (book.revision + 1),
			date,
			customer: priced.customerCode || "",
			total: String(priced.total),
			status: "Open",
			data: JSON.stringify({
				lines: input.lines,
				discount: input.discount,
				percent: !!input.percent,
				tax: input.tax,
				customerName: priced.customer,
			}),
			by: user.id,
			created: now,
		};
		return {
			entries: [...book.entries, entry],
			company: state.id,
			revision: book.revision + 1,
			quote: entry,
		};
	}
	if (data.refund) {
		const receipt = refund(book, data.refund, user, now, cfg);
		const entries = [...book.entries, receipt];
		inventory(
			entries,
			cfg.allowNegativeStock === true,
			book.entries.length,
		);
		return {
			entries,
			company: state.id,
			revision: book.revision + 1,
			receipt,
		};
	}
	const input = data.sale;
	// Resolve authoritative prices only for the requested SKUs. Stock is
	// validated against the entire movement history below, including this sale.
	checkLines(input.lines);
	const requested = new Set(
		input.lines.map((line) => String(line.item).toLowerCase()),
	);
	const subset = book.entries.filter((row) => {
		if (row.kind === "Customers") return row.code === input.customer;
		if (row.kind === "Items") return requested.has(row.code.toLowerCase());
		return (
			(row.kind === "Prices" || row.kind === "Units") &&
			requested.has(row.item.toLowerCase())
		);
	});
	if (cfg.requireShift)
		check(drawer(book, cfg).active, "Open a shift before billing.");
	const promotion = input.promotion
		? book.entries.find(
				(r) =>
					r.kind === "Promotions" &&
					r.code === input.promotion &&
					r.active === "Yes",
			)
		: undefined;
	check(!input.promotion || promotion, "Promotion is not active.");
	const result = quote(
		catalogue(subset, cfg, input.customer, []),
		cfg,
		input,
		{
			promotion,
			loyaltyBalance: loyaltyBalances(book.entries)[input.customer] || 0,
		},
	);
	if (user.role !== "admin" && !input.promotion && result.discount > 0) {
		// Per-user limit wins; null in the matrix (or no matrix) keeps
		// following maxCashierDiscountPercent. Above the limit the
		// manager (admin) PIN approval path is unchanged.
		const limit = effectivePermissions(user, cfg).maxDiscountPercent;
		const manual = result.discount - Number(result.loyaltyAmount || 0);
		const percent = result.gross ? (manual / result.gross) * 100 : 0;
		check(
			percent <= limit + 1e-9 || input.adminApproved === true,
			"Discount above your limit (" + limit + "%). Ask an administrator.",
		);
	}
	const balance = Math.max(
		0,
		-Math.round(result.change * 10 ** cfg.precision),
	);
	if (balance > 0) {
		check(
			input.credit === true && result.customerCode,
			"Payment is short. Select a customer and enable Credit sale for udhaar.",
		);
		const client = book.entries.find(
			(r) => r.kind === "Customers" && r.code === result.customerCode,
		);
		if (client?.creditLimit !== undefined && client.creditLimit !== "") {
			const scale = 10 ** cfg.precision;
			const outstanding = Math.round(
				(customerBalances(book.entries, cfg.precision)[
					result.customerCode
				] || 0) * scale,
			);
			check(
				outstanding + balance <=
					Math.round(Number(client.creditLimit) * scale),
				"Credit limit exceeded for " + result.customer + ".",
			);
		}
	}
	// Stored-value payment components are validated against the
	// derived balances: a gift card must be active with enough
	// balance; a layaway must be active, belong to this customer
	// and hold at least the amount being spent.
	const saleDate = new Intl.DateTimeFormat("sv-SE", {
		timeZone: cfg.timezone,
	}).format(new Date(now));
	if (result.gift > 0) {
		const card = giftCards(book.entries, cfg.precision, saleDate).find(
			(row) => row.code.toLowerCase() === result.giftCard.toLowerCase(),
		);
		check(Boolean(card), "Unknown gift card " + result.giftCard + ".");
		check(
			card.status === "Active",
			"Gift card " + card.code + " is " + card.status.toLowerCase() + ".",
		);
		check(
			minorOf(result.gift, cfg.precision) <= card.balanceMinor,
			"Gift card balance is only " +
				formatMinor(card.balanceMinor, cfg.precision) +
				".",
		);
		result.giftCard = card.code;
	}
	let completingLayaway = null;
	if (result.layawayAmount > 0) {
		completingLayaway =
			layaways(book.entries, cfg.precision).find(
				(row) => row.reference === result.layawayRef,
			) || null;
		check(
			completingLayaway?.status === "Active",
			"Select an active layaway.",
		);
		check(
			completingLayaway.customer === result.customerCode,
			"Layaway belongs to another customer.",
		);
		check(
			minorOf(result.layawayAmount, cfg.precision) <=
				minorOf(completingLayaway.depositBalance, cfg.precision),
			"Layaway deposit held is only " +
				completingLayaway.depositBalance.toFixed(cfg.precision) +
				".",
		);
	}
	// Warehouse/branch for this sale: explicit choice, else the store
	// defaults from Settings, else Main / untagged. Stock, batches and
	// serials are all spent from that warehouse only.
	const stockWarehouse = resolveWarehouse(
		book.entries,
		input.warehouse || cfg.defaultWarehouse || DEFAULT_WAREHOUSE,
	);
	check(
		Boolean(stockWarehouse),
		"Unknown warehouse. Add it under Inventory → Warehouses.",
	);
	const branch = input.branch
		? resolveBranch(book.entries, input.branch)
		: cfg.defaultBranch || "";
	check(!input.branch || branch, "Unknown branch.");
	const serialsBySerial = new Map(
		serialRegister(book.entries).map((row) => [
			row.serial.toLowerCase(),
			row,
		]),
	);
	const itemMasters = new Map(
		book.entries
			.filter((r) => r.kind === "Items")
			.map((r) => [key(r.code), r]),
	);
	const pendingByItem = new Map();
	const claimedSerials = new Set();
	result.lines = result.lines.map((line, i) => {
		const serials = parseSerials(input.lines[i]?.serials);
		const tracked =
			itemMasters.get(key(line.item))?.serialTracked === "Yes";
		if (tracked)
			check(
				serials.length > 0,
				"Enter serial numbers for " + line.name + ".",
			);
		if (serials.length) {
			check(
				Number.isInteger(line.received) &&
					serials.length === line.received,
				"Serial count must equal quantity for " + line.name + ".",
			);
			for (const serial of serials) {
				check(
					!claimedSerials.has(serial.toLowerCase()),
					"Duplicate serial: " + serial,
				);
				claimedSerials.add(serial.toLowerCase());
				const known = serialsBySerial.get(serial.toLowerCase());
				check(
					known &&
						key(known.item) === key(line.item) &&
						known.status === "In stock",
					"Serial not in stock: " + serial,
				);
				check(
					key(known.warehouse) === key(stockWarehouse),
					"Serial " +
						serial +
						" is in warehouse " +
						known.warehouse +
						", not " +
						stockWarehouse +
						".",
				);
			}
		}
		// FEFO: earliest-expiry lots are spent first and the allocation
		// is recorded on the line; unbatched items keep the old shape.
		const pending = pendingByItem.get(key(line.item)) || [];
		const allocation = allocateFEFO(
			book.entries,
			line.item,
			stockWarehouse,
			line.received,
			pending,
		);
		pendingByItem.set(key(line.item), [...pending, ...allocation]);
		const out = { ...line };
		if (allocation.some((part) => part.batch)) out.batches = allocation;
		if (serials.length) out.serials = serials;
		return out;
	});
	const receipt = {
		...result,
		kind: "Sale",
		credit: balance > 0,
		balance: balance / 10 ** cfg.precision,
		change: balance > 0 ? 0 : result.change,
		reference: (cfg.invoicePrefix || "S") + "-" + (book.revision + 1),
		by: user.id,
		cashier: user.name,
		created: now,
		date: new Intl.DateTimeFormat("sv-SE", {
			timeZone: cfg.timezone,
		}).format(new Date(now)),
		company: cfg.company,
		warehouse: cfg.warehouse,
		stockWarehouse,
		branch,
		currency: cfg.currency,
		precision: cfg.precision,
		// Snapshot the store profile so reprints match the original receipt
		// even after settings change.
		profile: {
			phone: cfg.phone || "",
			address: cfg.address || "",
			taxId: cfg.taxId || "",
			receiptHeader: cfg.receiptHeader || "",
			receiptFooter: cfg.receiptFooter || "",
			returnPolicy: cfg.returnPolicy || "",
			taxName: cfg.taxName || "Tax",
			paperWidth: cfg.paperWidth || "80",
			showCustomerOnReceipt: cfg.showCustomerOnReceipt !== false,
			showCashierOnReceipt: cfg.showCashierOnReceipt !== false,
			currencySymbol: cfg.currencySymbol || "",
			receiptDesign: cfg.receiptDesign || "classic",
			receiptFontSize: cfg.receiptFontSize || "normal",
			showInvoiceBarcode: cfg.showInvoiceBarcode === true,
			receiptLogoText: cfg.receiptLogoText || "",
			digitalMode: cfg.digitalMode || "off",
			digitalPosId: cfg.digitalPosId || "",
		},
	};
	// Completing a layaway, opening an installment plan, booking a
	// delivery and queueing the FBR/PRA digital invoice all commit
	// in the same book write as the sale itself.
	let entries = book.entries;
	if (completingLayaway) {
		const excess =
			minorOf(completingLayaway.depositBalance, cfg.precision) -
			minorOf(result.layawayAmount, cfg.precision);
		entries = entries.map((r) =>
			r.kind === "Layaway" && r.reference === completingLayaway.reference
				? {
						...r,
						status: "Completed",
						resolution:
							excess > 0n
								? input.layawayExcess === "Refund"
									? "Refund"
									: "Credit"
								: "",
						resolutionDate: excess > 0n ? receipt.date : "",
						resolutionMethod:
							excess > 0n && input.layawayExcess === "Refund"
								? cfg.cash
								: "",
					}
				: r,
		);
	}
	entries = [...entries, receipt];
	if (input.installment && balance > 0) {
		const count = Number(input.installment.count);
		check(
			Number.isInteger(count) && count >= 2 && count <= 60,
			"Choose 2 to 60 installments.",
		);
		check(
			["Weekly", "Monthly"].includes(input.installment.frequency),
			"Choose Weekly or Monthly installments.",
		);
		const firstDue = String(input.installment.firstDue || "");
		check(
			/^\d{4}-\d\d-\d\d$/.test(firstDue) &&
				new Date(firstDue).toISOString().startsWith(firstDue),
			"Invalid first installment due date.",
		);
		entries.push({
			kind: "Installments",
			reference: "QIST-" + (book.revision + 1),
			date: receipt.date,
			customer: result.customerCode,
			saleRef: receipt.reference,
			total: formatMinor(BigInt(balance), cfg.precision),
			count: String(count),
			frequency: input.installment.frequency,
			firstDue,
			status: "Active",
			data: JSON.stringify(
				installmentSchedule(
					BigInt(balance),
					count,
					input.installment.frequency,
					firstDue,
					cfg.precision,
				),
			),
			by: user.id,
			created: now,
		});
	}
	if (input.delivery?.address) {
		const charges = fixed(input.delivery.charges || "0", cfg.precision);
		entries.push({
			kind: "Delivery",
			reference: "DL-" + (book.revision + 1),
			date: receipt.date,
			saleRef: receipt.reference,
			customer: result.customer,
			address: String(input.delivery.address).trim().slice(0, 200),
			rider: String(input.delivery.rider || "")
				.trim()
				.slice(0, 80),
			charges: formatMinor(BigInt(charges), cfg.precision),
			method: [cfg.cash, cfg.bank].includes(input.delivery.method)
				? input.delivery.method
				: cfg.cash,
			status: "Pending",
			remarks: String(input.delivery.remarks || "")
				.trim()
				.slice(0, 120),
			statusDate: "",
			by: user.id,
			created: now,
		});
	}
	if (cfg.digitalMode === "FBR" || cfg.digitalMode === "PRA") {
		// Queue only: the sale is never blocked by fiscalisation.
		const customerRow =
			book.entries.find(
				(r) => r.kind === "Customers" && r.code === result.customerCode,
			) || {};
		const itemRows = Object.fromEntries(
			book.entries
				.filter((r) => r.kind === "Items")
				.map((r) => [r.code, r]),
		);
		entries.push({
			kind: "DigitalInvoices",
			reference: receipt.reference,
			date: receipt.date,
			mode: cfg.digitalMode,
			status: "Pending",
			attempts: "0",
			authorityNumber: "",
			message: "",
			data: JSON.stringify(
				digitalPayload(receipt, cfg, customerRow, itemRows),
			),
			by: user.id,
			created: now,
		});
	}
	inventory(entries, cfg.allowNegativeStock === true, book.entries.length);
	if (cfg.allowNegativeStock !== true) {
		const before = new Map(
			warehouseStock(book.entries).map((row) => [
				key(row.item, row.warehouse),
				row.quantity,
			]),
		);
		for (const row of warehouseStock(entries))
			check(
				row.quantity >= 0 ||
					(before.get(key(row.item, row.warehouse)) ?? 0) < 0,
				"Negative stock for " +
					row.item +
					" in warehouse " +
					row.warehouse +
					".",
			);
	}
	return {
		entries,
		company: state.id,
		revision: book.revision + 1,
		receipt,
	};
}
export function receiptText(r, cfg) {
	const profile = { ...(cfg || {}), ...(r.profile || {}) };
	const money = (n) => Number(n).toFixed(r.precision);
	const width = String(profile.paperWidth) === "58" ? 32 : 48;
	const design = ["modern", "compact", "detailed", "minimal"].includes(
		profile.receiptDesign,
	)
		? profile.receiptDesign
		: "classic";
	const rule = (design === "modern" ? "=" : "-").repeat(width);
	const wrap = (text) => {
		const lines = [];
		for (const part of String(text).split("\n")) {
			let rest = part.trim();
			while (rest.length > width) {
				let cut = rest.lastIndexOf(" ", width);
				if (cut < width / 2) cut = width;
				lines.push(rest.slice(0, cut).trim());
				rest = rest.slice(cut).trim();
			}
			if (rest) lines.push(rest);
		}
		return lines;
	};
	const center = (text) => {
		const t = String(text).slice(0, width);
		return " ".repeat(Math.max(0, Math.floor((width - t.length) / 2))) + t;
	};
	const row = (left, right) => {
		const l = String(left).slice(
			0,
			Math.max(1, width - String(right).length - 1),
		);
		return (
			l +
			" ".repeat(Math.max(1, width - l.length - String(right).length)) +
			right
		);
	};
	const taxName = profile.taxName || "Tax";
	const balance = Number(r.balance || 0);
	const logo = profile.receiptLogoText
		? [center(profile.receiptLogoText)]
		: [];
	const header = [
		...logo,
		...(design === "modern" || design === "minimal"
			? [center(String(r.company).toUpperCase())]
			: wrap(r.company)),
		...(profile.receiptHeader ? wrap(profile.receiptHeader) : []),
		...(design === "minimal"
			? []
			: profile.address
				? wrap(profile.address)
				: []),
		design !== "minimal" && profile.phone ? "Phone " + profile.phone : "",
		design !== "minimal" && profile.taxId ? "NTN " + profile.taxId : "",
		design === "minimal" ? "" : r.warehouse,
	];
	const meta = [
		r.kind + " " + r.reference + "  " + r.date,
		r.original ? "Refund for " + r.original + " · " + r.reason : "",
		profile.showCashierOnReceipt === false || design === "minimal"
			? ""
			: "Cashier " + r.cashier,
		profile.showCustomerOnReceipt === false || design === "minimal"
			? ""
			: "Customer " + r.customer,
		design === "minimal"
			? ""
			: r.list + " · " + (profile.currencySymbol || r.currency),
	];
	const itemLines =
		design === "compact" || design === "minimal"
			? r.lines.map((l) =>
					row(
						design === "compact"
							? `${l.quantity} x ${l.name}`
							: l.name,
						money(l.amount),
					),
				)
			: design === "modern"
				? r.lines.flatMap((l) => [
						row(l.name, money(l.amount)),
						`  ${l.quantity} ${l.unit} × ${l.rate}`,
					])
				: r.lines.flatMap((l) => [
						...wrap(l.item + " " + l.name),
						l.quantity +
							" " +
							l.unit +
							" × " +
							l.rate +
							" = " +
							money(l.amount),
						...(design === "detailed"
							? [
									`  Code ${l.item} · Unit ${l.unit} · Rate ${l.rate}`,
								]
							: []),
					]);
	const totals = [
		design === "detailed"
			? row(
					"Items",
					String(r.lines.reduce((n, l) => n + Number(l.quantity), 0)),
				)
			: "",
		design === "minimal" ? "" : row("Subtotal", money(r.gross)),
		r.discount ? row("Discount", "-" + money(r.discount)) : "",
		r.promotion ? "Promotion " + r.promotion : "",
		r.loyaltyRedeemed
			? "Loyalty redeemed " + Math.abs(r.loyaltyRedeemed) + " pts"
			: "",
		r.loyaltyEarned ? "Loyalty earned " + r.loyaltyEarned + " pts" : "",
		r.tax || r.taxRate
			? row(taxName + " " + r.taxRate + "%", money(r.tax))
			: "",
		design === "modern" ? rule : "",
		"TOTAL " + money(r.total),
		design === "modern" ? rule : "",
	];
	const payment =
		design === "minimal"
			? []
			: [
					row(
						r.cashMethod,
						money(balance > 0 ? Math.min(r.cash, r.due) : r.cash),
					),
					r.bank ? row(r.bankMethod, money(r.bank)) : "",
					r.gift
						? row("Gift card " + (r.giftCard || ""), money(r.gift))
						: "",
					r.layawayAmount
						? row("Layaway deposit", money(r.layawayAmount))
						: "",
					balance > 0 ? row("Paid", money(r.total - balance)) : "",
					balance > 0
						? row("Balance due", money(balance))
						: row("Change", money(r.change)),
				];
	const digital =
		profile.digitalMode === "FBR" || profile.digitalMode === "PRA"
			? [
					rule,
					center(profile.digitalMode + " Digital Invoice"),
					profile.digitalPosId
						? center("POS ID " + profile.digitalPosId)
						: "",
					center("Invoice " + r.reference),
					profile.taxId ? center("Seller NTN " + profile.taxId) : "",
				]
			: [];
	const barcode = profile.showInvoiceBarcode
		? (() => {
				const encoded = encodeCode39(r.reference);
				let line = "";
				if (encoded.width <= width) {
					const scale = Math.max(
						1,
						Math.floor(width / encoded.width),
					);
					let cursor = 0;
					for (const bar of encoded.bars) {
						line += " ".repeat((bar.x - cursor) * scale);
						line += "█".repeat(bar.width * scale);
						cursor = bar.x + bar.width;
					}
				} else {
					// Down-sample the modules into the slip width so the
					// barcode line never overflows the paper/preview.
					for (let col = 0; col < width; col++) {
						const at = ((col + 0.5) / width) * encoded.width;
						line += encoded.bars.some(
							(bar) => at >= bar.x && at < bar.x + bar.width,
						)
							? "█"
							: " ";
					}
					line = line.trimEnd();
				}
				return [line, line, center(r.reference)];
			})()
		: [];
	const lines = [
		...header,
		design === "minimal" ? "" : rule,
		...meta,
		design === "compact" || design === "minimal" ? "" : rule,
		...itemLines,
		design === "compact" || design === "minimal" ? "" : rule,
		...totals,
		...(payment.length ? [rule, ...payment] : []),
		...(profile.returnPolicy && design !== "minimal"
			? [rule, ...wrap(profile.returnPolicy)]
			: []),
		...(profile.receiptFooter
			? [design === "minimal" ? "" : rule, ...wrap(profile.receiptFooter)]
			: []),
		...digital,
		...barcode,
	];
	return lines.filter(Boolean).join("\n");
}

// Work in minor units and use the payment method stored on each document.
export function summary(entries, precision, from = "", to = "") {
	const scale = 10 ** precision;
	const units = (n) => BigInt(Math.round(Number(n) * scale));
	const money = (n) => {
		check(
			Number.isSafeInteger(Number(n)),
			"Report exceeds safe precision. Narrow the date range.",
		);
		return Number(n) / scale;
	};
	const payments = new Map();
	function move(method, amount) {
		if (amount) payments.set(method, (payments.get(method) || 0n) + amount);
	}
	let sales = 0n,
		returns = 0n,
		tax = 0n,
		discount = 0n,
		purchases = 0n,
		purchaseReturns = 0n,
		paid = 0n,
		expenses = 0n,
		credit = 0n,
		receipts = 0n,
		supplierPayments = 0n,
		giftIssued = 0n,
		giftRedeemed = 0n,
		layawayDeposits = 0n,
		layawayRefunds = 0n,
		layawayApplied = 0n,
		deliveryCharges = 0n,
		rentalDeposits = 0n,
		rentalRefunds = 0n,
		rentalExtra = 0n;
	const rows = [];
	const inRange = (date) => date && date >= from && (!to || date <= to);
	// Layaway deposit spent by each completed sale, for the excess
	// refund/credit amount (the rest of the deposit was applied).
	const layawaySpent = new Map();
	for (const r of entries)
		if ((r.kind === "Sale" || r.kind === "Return") && r.layawayRef)
			layawaySpent.set(
				r.layawayRef,
				(layawaySpent.get(r.layawayRef) || 0n) +
					(r.kind === "Sale" ? 1n : -1n) * units(r.layawayAmount),
			);
	for (const r of entries) {
		// A layaway refund and a delivery-charge reversal move money
		// on their resolution/status date, not the creation date.
		if (r.kind === "Layaway" && r.resolution === "Refund") {
			const refundAmount =
				units(r.deposit) -
				(r.status === "Completed"
					? layawaySpent.get(r.reference) || 0n
					: 0n);
			if (refundAmount > 0n && inRange(r.resolutionDate)) {
				layawayRefunds += refundAmount;
				move(r.resolutionMethod, -refundAmount);
				rows.push({
					date: r.resolutionDate,
					reference: r.reference,
					type: "Layaway refund",
					party: r.customer,
					operator: r.by,
					amount: -money(refundAmount),
				});
			}
		}
		if (
			r.kind === "Delivery" &&
			r.status === "Cancelled" &&
			units(r.charges) > 0n &&
			inRange(r.statusDate || r.date)
		) {
			deliveryCharges -= units(r.charges);
			move(r.method, -units(r.charges));
			rows.push({
				date: r.statusDate || r.date,
				reference: r.reference,
				type: "Delivery refund",
				party: r.customer,
				operator: r.by,
				amount: -money(units(r.charges)),
			});
		}
		if (r.kind === "Rentals" && r.status === "Returned") {
			// Return settlement moves money on the return date.
			if (inRange(r.returnDate)) {
				if (units(r.refund || 0) > 0n) {
					rentalRefunds += units(r.refund);
					move(r.depositMethod, -units(r.refund));
					rows.push({
						date: r.returnDate,
						reference: r.reference,
						type: "Rental deposit refund",
						party: r.customer,
						operator: r.by,
						amount: -money(units(r.refund)),
					});
				}
				if (units(r.extraDue || 0) > 0n && r.payMethod !== "Credit") {
					rentalExtra += units(r.extraDue);
					move(r.payMethod, units(r.extraDue));
					rows.push({
						date: r.returnDate,
						reference: r.reference,
						type: "Rental charges",
						party: r.customer,
						operator: r.by,
						amount: money(units(r.extraDue)),
					});
				}
			}
		}
		if (!r.date || r.date < from || (to && r.date > to)) continue;
		if (r.kind === "Sale" || r.kind === "Return") {
			const sign = r.kind === "Sale" ? 1n : -1n;
			const amount = units(r.total);
			if (sign === 1n) sales += amount;
			else returns += amount;
			tax += sign * units(r.tax);
			discount += sign * units(r.discount);
			credit += sign * units(r.balance || 0);
			giftRedeemed += sign * units(r.gift || 0);
			layawayApplied += sign * units(r.layawayAmount || 0);
			// Cash actually moves only for the paid part of a credit sale.
			move(r.cashMethod, sign * (units(r.due) - units(r.balance || 0)));
			move(r.bankMethod, sign * units(r.bank));
			rows.push({
				date: r.date,
				reference: r.reference,
				type: r.kind,
				party: r.customer,
				operator: r.cashier,
				amount: money(amount * sign),
			});
		} else if (r.kind === "Purchases" && r.outstanding != null) {
			const total = units(r.invoiceTotal ?? r.total);
			purchases += total;
			paid += units(r.paid);
			move(r.method, -units(r.paid));
			rows.push({
				date: r.date,
				reference: r.reference,
				type: "Purchase",
				party: r.supplier,
				operator: r.by,
				amount: -money(total),
			});
		} else if (r.kind === "PurchaseReturns" && r.invoiceTotal != null) {
			const total = units(r.invoiceTotal);
			purchaseReturns += total;
			rows.push({
				date: r.date,
				reference: r.reference,
				type: "Purchase return",
				party: r.supplier,
				operator: r.by,
				amount: money(total),
			});
		} else if (r.kind === "Payments") {
			const amount = units(r.amount);
			if (r.partyType === "Customer") {
				receipts += amount;
				move(r.method, amount);
			} else {
				supplierPayments += amount;
				move(r.method, -amount);
			}
			rows.push({
				date: r.date,
				reference: r.reference,
				type: r.partyType === "Customer" ? "Receipt" : "Payment",
				party: r.party,
				operator: r.by,
				amount: money(r.partyType === "Customer" ? amount : -amount),
			});
		} else if (r.kind === "Expenses") {
			expenses += units(r.amount);
			move(r.method, -units(r.amount));
			rows.push({
				date: r.date,
				reference: r.reference,
				type: "Expense",
				party: r.account,
				operator: r.by,
				amount: -money(units(r.amount)),
			});
		} else if (r.kind === "GiftCards") {
			giftIssued += units(r.amount);
			move(r.method, units(r.amount));
			rows.push({
				date: r.date,
				reference: r.code,
				type: "Gift card issued",
				party: r.customer || "",
				operator: r.by,
				amount: money(units(r.amount)),
			});
		} else if (r.kind === "Layaway") {
			layawayDeposits += units(r.deposit);
			move(r.method, units(r.deposit));
			rows.push({
				date: r.date,
				reference: r.reference,
				type: "Layaway deposit",
				party: r.customer,
				operator: r.by,
				amount: money(units(r.deposit)),
			});
		} else if (r.kind === "Rentals") {
			rentalDeposits += units(r.deposit);
			move(r.depositMethod, units(r.deposit));
			rows.push({
				date: r.date,
				reference: r.reference,
				type: "Rental deposit",
				party: r.customer,
				operator: r.by,
				amount: money(units(r.deposit)),
			});
			if (r.status === "Cancelled" && units(r.deposit) > 0n) {
				rentalRefunds += units(r.deposit);
				move(r.depositMethod, -units(r.deposit));
			}
		} else if (r.kind === "Delivery" && units(r.charges) > 0n) {
			deliveryCharges += units(r.charges);
			move(r.method, units(r.charges));
			rows.push({
				date: r.date,
				reference: r.reference,
				type: "Delivery charges",
				party: r.customer,
				operator: r.by,
				amount: money(units(r.charges)),
			});
		}
	}
	return {
		totals: {
			Sales: money(sales),
			Refunds: money(returns),
			"Net sales incl. tax": money(sales - returns),
			"Net discount": money(discount),
			"Net tax": money(tax),
			Purchases: money(purchases),
			"Purchase returns": money(purchaseReturns),
			"Purchase payments": money(paid),
			"Unpaid at purchase": money(purchases - paid),
			Expenses: money(expenses),
			"Credit sales (udhaar)": money(credit),
			"Customer receipts": money(receipts),
			"Supplier payments": money(supplierPayments),
			"Gift cards issued": money(giftIssued),
			"Gift cards redeemed": money(giftRedeemed),
			"Layaway deposits": money(layawayDeposits),
			"Layaway refunds": money(layawayRefunds),
			"Delivery charges": money(deliveryCharges),
			"Rental deposits": money(rentalDeposits),
			"Rental refunds": money(rentalRefunds),
			"Rental charges collected": money(rentalExtra),
			"Net payments": money(
				sales -
					returns -
					credit +
					receipts -
					supplierPayments -
					paid -
					expenses +
					giftIssued -
					giftRedeemed +
					layawayDeposits -
					layawayRefunds -
					layawayApplied +
					deliveryCharges +
					rentalDeposits -
					rentalRefunds +
					rentalExtra,
			),
		},
		methods: Array.from(payments, ([method, value]) => ({
			method,
			amount: money(value),
		})),
		rows: rows.reverse(),
	};
}

// A drawer belongs to the local register. Posting order determines shift membership.
export function drawer(book, cfg) {
	const events = book.entries.filter((r) =>
		["Open", "Close"].includes(r.kind),
	);
	const last = events.at(-1);
	const view = {
		revision: book.revision,
		history: events.filter((r) => r.kind === "Close").reverse(),
	};
	if (last?.kind !== "Open") return view;
	const report = summary(
		book.entries.slice(book.entries.lastIndexOf(last) + 1),
		cfg.precision,
	);
	const net =
		report.methods.find((m) => m.method === last.method)?.amount || 0;
	const scale = 10 ** cfg.precision;
	const expected = Math.round(last.opening * scale) + Math.round(net * scale);
	check(Number.isSafeInteger(expected), "Drawer total exceeds precision.");
	return { ...view, active: last, expected: expected / scale, net };
}
export function postDrawer(book, data, state, user, now) {
	const cfg = state.settings;
	const view = drawer(book, cfg);
	check(
		data.revision === book.revision,
		"Drawer changed. Refresh before continuing.",
	);
	check(
		data.action === (view.active ? "Close" : "Open"),
		"Check current shift.",
	);
	const scale = 10 ** cfg.precision;
	const amount = fixed(data.amount, cfg.precision);
	const notes = String(data.notes || "").trim();
	check(notes.length <= 200, "Shorten shift notes.");
	const event = {
		kind: data.action,
		reference: "D-" + (book.revision + 1),
		by: user.id,
		operator: user.name,
		created: now,
		date: new Intl.DateTimeFormat("sv-SE", {
			timeZone: cfg.timezone,
		}).format(new Date(now)),
		notes,
	};
	if (view.active) {
		const difference = amount - Math.round(view.expected * scale);
		check(!difference || notes, "Explain the cash difference.");
		Object.assign(event, {
			opening: view.active.opening,
			shift: view.active.reference,
			method: view.active.method,
			net: view.net,
			expected: view.expected,
			counted: amount / scale,
			difference: difference / scale,
		});
	} else Object.assign(event, { method: cfg.cash, opening: amount / scale });
	return {
		company: state.id,
		revision: book.revision + 1,
		entries: [...book.entries, event],
	};
}
