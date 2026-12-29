<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, onBeforeUnmount, nextTick } from "vue";
import type { TerminalHost } from "./terminalHost";
import { catalogue, quote, receiptText } from "../offline/terminal/billing.mjs";
import { giftCards, layaways } from "../offline/terminal/operations.mjs";
import { digitalQrText } from "../offline/terminal/fbr.mjs";
import CustomerTypeahead from "./CustomerTypeahead.vue";
import QrCode from "./QrCode.vue";
const props = defineProps<{
	admin: boolean;
	host: TerminalHost;
	settings: Record<string, any>;
	// Quote handed over from the Quotations module to load into the cart.
	quoteLoad?: Record<string, any>;
	// Layaway handed over from Operations to complete in the cart.
	layawayLoad?: Record<string, any>;
}>();
const emit = defineEmits<{ quoteLoaded: []; layawayLoaded: [] }>();
type Line = { item: string; unit: string; quantity: string; serials?: string };
const blank = () => ({
	customer: "",
	lines: [] as Line[],
	discount: "0",
	percent: false,
	// Store default tax applies to every new sale automatically.
	tax: String(props.settings.defaultTaxRate || 0),
	cash: "",
	bank: "0",
	credit: false,
	promotion: "",
	loyaltyRedeem: 0,
	adminPin: "",
	// Stock is spent from this warehouse; the sale is tagged with this
	// branch. Both default from Settings and only show selectors when
	// extra warehouses/branches exist.
	warehouse: props.settings.defaultWarehouse || "Main",
	branch: props.settings.defaultBranch || "",
	// Stored-value payment components + Phase 4C sale extras.
	giftCard: "",
	gift: "0",
	layawayRef: "",
	layawayAmount: "0",
	layawayExcess: "Credit",
	installment: null as null | { count: number; frequency: string; firstDue: string },
	delivery: null as null | {
		address: string;
		rider: string;
		charges: string;
		method: string;
	},
});
const sale = ref(blank()),
	book = shallowRef<any>(),
	receipt = ref<any>(),
	busy = ref(false),
	error = ref(""),
	search = ref(""),
	printer = ref(""),
	printers = ref<string[]>([]);
const receiptPage = ref(0);
const pageSize = 50;
const customers = computed(() =>
	book.value.entries.filter((r: any) => r.kind === "Customers" && !r.erpDisabled),
);
function onCustomerSaved(customer: any, revision: number) {
	book.value.revision = revision;
	const at = book.value.entries.findIndex(
		(r: any) => r.kind === "Customers" && r.code === customer.code,
	);
	if (at >= 0) book.value.entries[at] = customer;
	else book.value.entries.push(customer);
	notice.value = "Customer " + customer.name + " saved.";
}
const catalog = computed(() =>
	catalogue(book.value.entries, props.settings, sale.value.customer, book.value.balances),
);
const category = ref("");
const categories = computed(() => [
	...new Set(catalog.value.options.map((r: any) => r.category).filter(Boolean)),
]);
const matches = computed(() => {
	const query = search.value.trim().toLowerCase();
	const hits: typeof catalog.value.options = [];
	for (const row of catalog.value.options) {
		if (category.value && (row as any).category !== category.value) continue;
		if (!query || [row.item, row.name, row.barcode].some((value) => value?.toLowerCase().includes(query)))
			hits.push(row);
		if (hits.length === 60) break;
	}
	return hits;
});
const warehouses = computed(() => [
	"Main",
	...(book.value?.entries || [])
		.filter((r: any) => r.kind === "Warehouses" && r.code?.toLowerCase() !== "main")
		.map((r: any) => r.code),
]);
const branches = computed(() =>
	(book.value?.entries || []).filter((r: any) => r.kind === "Branches").map((r: any) => r.code),
);
function lineSerialTracked(line: Line) {
	return !!catalog.value.options.find(
		(r: any) => r.item === line.item && r.unit === line.unit,
	)?.serialTracked;
}
const promotions = computed(() =>
	(book.value?.entries || []).filter((r: any) => r.kind === "Promotions" && r.active === "Yes"),
);
const activePromotion = computed(() => promotions.value.find((r: any) => r.code === sale.value.promotion));
const loyaltyBalance = computed(() =>
	sale.value.customer ? (book.value?.loyaltyBalances?.[sale.value.customer] ?? 0) : 0,
);
const totals = computed(() => {
	try {
		return {
			value: quote(catalog.value, props.settings, sale.value, {
				promotion: activePromotion.value,
				loyaltyBalance: loyaltyBalance.value,
			}),
		};
	} catch (e) {
		return { error: (e as Error).message };
	}
});
const money = (n: number) => n.toFixed(props.settings.precision);
const searchInput = ref<HTMLInputElement>();
const cartBody = ref<HTMLElement>();
const justAdded = ref(false);
let justAddedTimer: ReturnType<typeof setTimeout> | undefined;
const totalQuantity = computed(() =>
	sale.value.lines.reduce((sum, line) => sum + (Number.parseFloat(line.quantity) || 0), 0),
);
function focusSearch() {
	void nextTick(() => searchInput.value?.focus());
}
function add(r: { item: string; unit: string }) {
	// Newest item goes on top, same as the ERPNext-connected register,
	// so the cashier always sees what was just scanned.
	sale.value.lines.unshift({ item: r.item, unit: r.unit, quantity: "1" });
	search.value = "";
	justAdded.value = true;
	clearTimeout(justAddedTimer);
	justAddedTimer = setTimeout(() => (justAdded.value = false), 1200);
	void nextTick(() => cartBody.value?.scrollTo({ top: 0 }));
	// Keep the scanner/keyboard on search so the next item can be rung up
	// without reaching for the mouse.
	focusSearch();
}
function lineName(line: Line) {
	return catalog.value.options.find((r) => r.item === line.item && r.unit === line.unit)?.name || line.item;
}
function step(line: Line, delta: number) {
	const current = Number.parseFloat(line.quantity);
	const next = Math.max(0, (Number.isFinite(current) ? current : 0) + delta);
	line.quantity = String(Math.round(next * 1000) / 1000);
}
// Discount, tax and split payment are actions, not permanent form fields
// (the Square/Shopify/Lightspeed pattern): a chip opens a small panel,
// and the result shows as a line in the totals. The sale fields and the
// quote maths underneath are unchanged.
const panel = ref<
	"" | "discount" | "tax" | "split" | "promotion" | "loyalty" | "gift" | "layaway" | "installment" | "delivery"
>("");
const draftGiftCode = ref("");
const draftGiftAmount = ref("");
const giftCheck = ref<any>();
const draftGiftIssue = ref("");
const draftLayawayDeposit = ref("");
const draftLayawayMethod = ref(props.settings.cash);
const draftInstallment = ref({ count: 3, frequency: "Monthly", firstDue: "" });
const draftDelivery = ref({ address: "", rider: "", charges: "0", method: props.settings.cash });
const hasGift = computed(() => Number.parseFloat(sale.value.gift) > 0);
const activeLayaways = computed(() =>
	sale.value.customer
		? layaways(book.value?.entries || [], props.settings.precision).filter(
				(r: any) => r.customer === sale.value.customer && r.status === "Active",
			)
		: [],
);
function checkGiftCard() {
	const code = draftGiftCode.value.trim();
	giftCheck.value = code
		? giftCards(book.value.entries, props.settings.precision).find(
				(c: any) => c.code.toLowerCase() === code.toLowerCase(),
			) || { code, status: "Unknown", balance: 0 }
		: undefined;
	if (giftCheck.value?.status === "Active" && !draftGiftAmount.value)
		draftGiftAmount.value = String(
			Math.min(
				giftCheck.value.balance,
				(totals.value as any).value?.total || giftCheck.value.balance,
			),
		);
}
function applyGift() {
	sale.value.giftCard = draftGiftCode.value.trim();
	sale.value.gift = draftGiftAmount.value.trim() || "0";
	panel.value = "";
}
function removeGift() {
	sale.value.giftCard = "";
	sale.value.gift = "0";
	panel.value = "";
}
async function issueGiftCard() {
	await run(async () => {
		const result = await props.host.standalone!({
			op: "billing",
			revision: book.value.revision,
			giftIssue: {
				amount: draftGiftIssue.value,
				method: props.settings.cash,
				customer: sale.value.customer,
			},
		});
		if (result.error || !result.value) throw Error(result.error || "Unable to issue gift card.");
		const value = result.value as any;
		book.value.revision = value.revision;
		book.value.entries.push(value.giftCard);
		notice.value =
			"Gift card " + value.giftCard.code + " issued for " + money(Number(value.giftCard.amount)) + ".";
		draftGiftIssue.value = "";
	});
}
async function holdLayaway() {
	await run(async () => {
		const result = await props.host.standalone!({
			op: "billing",
			revision: book.value.revision,
			layawayCreate: {
				customer: sale.value.customer,
				lines: JSON.parse(JSON.stringify(sale.value.lines)),
				discount: sale.value.discount,
				percent: sale.value.percent,
				tax: sale.value.tax,
				deposit: draftLayawayDeposit.value,
				method: draftLayawayMethod.value,
			},
		});
		if (result.error || !result.value) throw Error(result.error || "Unable to save layaway.");
		const value = result.value as any;
		book.value.revision = value.revision;
		book.value.entries.push(value.layaway);
		notice.value =
			"Layaway " + value.layaway.reference + " held with deposit " +
			money(Number(value.layaway.deposit)) + ". Stock is reserved, not deducted.";
		sale.value = blank();
		panel.value = "";
	});
}
function completeLayaway(row: any) {
	if (sale.value.lines.length) {
		error.value = "Current cart is not empty. Hold or clear it before completing a layaway.";
		return;
	}
	sale.value = {
		...blank(),
		customer: row.customer,
		lines: JSON.parse(JSON.stringify(row.lines)),
		discount: JSON.parse(row.data || "{}").discount || "0",
		percent: !!JSON.parse(row.data || "{}").percent,
		tax: JSON.parse(row.data || "{}").tax || "0",
		layawayRef: row.reference,
		layawayAmount: String(row.depositBalance),
	};
	panel.value = "";
	notice.value = "Layaway " + row.reference + " loaded. Deposit " + money(row.depositBalance) + " will be applied.";
	focusSearch();
}
function applyInstallment() {
	sale.value.installment = { ...draftInstallment.value };
	sale.value.credit = true;
	panel.value = "";
}
function applyDelivery() {
	sale.value.delivery = { ...draftDelivery.value };
	panel.value = "";
}
const draftLoyalty = ref("");
const adminPinInput = ref("");
const needsAdminPin = ref(false);
const notice = ref("");
const draftDiscount = ref("0");
const draftPercent = ref(false);
const draftTax = ref("0");
const hasDiscount = computed(() => Number.parseFloat(sale.value.discount) > 0);
const hasTax = computed(() => Number.parseFloat(sale.value.tax) > 0);
const hasBank = computed(() => Number.parseFloat(sale.value.bank) > 0);
function togglePanel(
	name: "discount" | "tax" | "split" | "promotion" | "loyalty" | "gift" | "layaway" | "installment" | "delivery",
) {
	if (panel.value === name) {
		panel.value = "";
		return;
	}
	draftDiscount.value = hasDiscount.value ? sale.value.discount : "";
	draftPercent.value = sale.value.percent;
	draftTax.value = hasTax.value ? sale.value.tax : "";
	panel.value = name;
}
async function applyDiscount() {
	const value = Number.parseFloat(draftDiscount.value) || 0;
	const gross = (totals.value as { value?: { gross: number } }).value?.gross || 0;
	const percent = draftPercent.value ? value : gross ? (value / gross) * 100 : 0;
	const limit = props.settings.maxCashierDiscountPercent ?? 100;
	if (!props.admin && percent > limit + 1e-9 && !sale.value.adminPin) {
		if (!needsAdminPin.value) {
			needsAdminPin.value = true;
			error.value = `Discount above your limit (${limit}%). Enter the admin PIN to approve.`;
			return;
		}
		const result = await props.host.standalone!({ op: "verifyAdminPin", pin: adminPinInput.value });
		if (result.error || !result.value) {
			error.value = result.error || "Incorrect admin PIN.";
			return;
		}
		sale.value.adminPin = adminPinInput.value;
		adminPinInput.value = "";
		needsAdminPin.value = false;
	}
	error.value = "";
	sale.value.discount = draftDiscount.value.trim() || "0";
	sale.value.percent = draftPercent.value;
	sale.value.promotion = "";
	panel.value = "";
}
function applyPromotion(code: string) {
	sale.value.promotion = code;
	panel.value = "";
}
function applyLoyalty() {
	sale.value.loyaltyRedeem = Math.max(0, Math.floor(Number(draftLoyalty.value) || 0));
	panel.value = "";
}
async function saveQuote() {
	if (!sale.value.lines.length) return;
	await run(async () => {
		const result = await props.host.standalone!({
			op: "billing",
			revision: book.value.revision,
			quote: JSON.parse(JSON.stringify(sale.value)),
		});
		if (result.error || !result.value) throw Error(result.error || "Unable to save quote.");
		notice.value = "Quote " + (result.value as any).quote.reference + " saved.";
		const fresh = await props.host.standalone!({ op: "billing" });
		if (fresh.value) book.value = fresh.value;
		sale.value = blank();
		panel.value = "";
	});
}
async function quoteStatus(reference: string, status: string) {
	const result = await props.host.standalone!({
		op: "billing",
		revision: book.value.revision,
		quoteStatus: { reference, status },
	});
	if (result.error || !result.value) throw Error(result.error || "Unable to update quote.");
	book.value.revision = (result.value as any).revision;
	const entry = book.value.entries.find((r: any) => r.kind === "Quotes" && r.reference === reference);
	if (entry) entry.status = status;
}
async function convertQuote(quoteRow: any) {
	if (sale.value.lines.length) {
		error.value = "Current cart is not empty. Hold or clear it before converting a quote.";
		return;
	}
	await run(async () => {
		const data = JSON.parse(quoteRow.data);
		sale.value = {
			...blank(),
			customer: quoteRow.customer || "",
			lines: data.lines,
			discount: data.discount || "0",
			percent: !!data.percent,
			tax: data.tax || "0",
		};
		await quoteStatus(quoteRow.reference, "Converted");
		notice.value = "Quote " + quoteRow.reference + " loaded into the cart.";
		focusSearch();
	});
}
function removeDiscount() {
	sale.value.discount = "0";
	sale.value.promotion = "";
	sale.value.loyaltyRedeem = 0;
	panel.value = "";
}
function applyTax() {
	sale.value.tax = draftTax.value.trim() || "0";
	panel.value = "";
}
function removeTax() {
	sale.value.tax = "0";
	panel.value = "";
}
const draftSaving = computed(() => {
	const value = Number.parseFloat(draftDiscount.value);
	const gross = (totals.value as { value?: { gross: number } }).value?.gross;
	if (!Number.isFinite(value) || value <= 0 || gross == null) return 0;
	return draftPercent.value ? (gross * value) / 100 : value;
});
// Quick tender amounts: exact due plus the next round notes above it.
const tenderOptions = computed(() => {
	const due = (totals.value as { value?: { due: number } }).value?.due;
	if (due == null) return [] as number[];
	const options = [due];
	for (const stepSize of [100, 500, 1000, 5000]) {
		const rounded = Math.ceil(due / stepSize) * stepSize;
		if (rounded > due && !options.includes(rounded)) options.push(rounded);
	}
	return options.slice(0, 4);
});
function scan() {
	const exact = catalog.value.byBarcode.get(search.value.trim());
	if (exact) add(exact);
	else if (matches.value.length === 1) add(matches.value[0]!);
}
async function run(fn: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	error.value = "";
	try {
		await fn();
	} catch (e) {
		error.value = (e as Error).message;
	} finally {
		busy.value = false;
	}
}
async function load(post = false) {
	// A deposit larger than the final total applies only up to the
	// total; the excess becomes khata credit (or a cash refund).
	if (post && sale.value.layawayRef && (totals.value as any).value) {
		const total = (totals.value as any).value.total;
		const cap = Math.max(
			0,
			total - (Number(sale.value.bank) || 0) - (Number(sale.value.gift) || 0),
		);
		if (Number(sale.value.layawayAmount) > cap)
			sale.value.layawayAmount = String(cap);
	}
	await run(async () => {
		const result = await props.host.standalone!({
			op: "billing",
			revision: book.value?.revision,
			sale: post
				? {
						...JSON.parse(JSON.stringify(sale.value)),
						cash: sale.value.credit && !sale.value.cash.trim() ? "0" : sale.value.cash,
					}
				: undefined,
		});
		if (!result.value || result.error)
			throw Error(result.error || "Check saved receipts before retrying.");
		if (post) {
			receipt.value = (result.value as any).receipt;
			book.value.revision = (result.value as any).revision;
		} else {
			book.value = result.value;
			receipt.value = null;
		}
		sale.value = blank();
		panel.value = "";
		if (post && props.settings.autoPrint) void nextTick(() => run(print));
		receiptPage.value = 0;
		search.value = "";
		if (!post) focusSearch();
	});
}
const quantities = ref<string[]>([]),
	reason = ref(""),
	preview = ref<any>();
function resetRefund() {
	quantities.value = [];
	reason.value = "";
	preview.value = null;
}
async function processRefund(confirm = false) {
	await run(async () => {
		const result = await props.host.standalone!({
			op: "billing",
			revision: book.value.revision,
			preview: !confirm,
			refund: {
				original: receipt.value.reference,
				quantities: receipt.value.lines.map((_: unknown, i: number) => quantities.value[i] || "0"),
				reason: reason.value,
			},
		});
		if (result.error || !result.value) throw Error(result.error || "Unable to return items.");
		const copy = (result.value as any).receipt;
		if (confirm) {
			receipt.value = copy;
			resetRefund();
		} else preview.value = copy;
	});
}
async function print() {
	const copy = JSON.parse(JSON.stringify(receipt.value));
	if (printer.value && props.host.printOn) await props.host.printOn(printer.value, receiptText(copy));
	else if (props.host.printReceipt) await props.host.printReceipt(copy);
	else window.print();
}
const receiptQuery = ref("");
const filteredReceipts = computed(() => {
	const term = receiptQuery.value.trim().toLowerCase();
	const rows = [...book.value.history].reverse();
	return term
		? rows.filter((r: any) =>
				[r.reference, r.customer, r.date].some((x) => x?.toLowerCase().includes(term)),
			)
		: rows.slice(receiptPage.value * pageSize, receiptPage.value * pageSize + pageSize);
});
const selectedCustomer = computed(() => customers.value.find((c: any) => c.code === sale.value.customer));
const digitalRow = computed(() =>
	receipt.value
		? (book.value?.entries || []).find(
				(r: any) => r.kind === "DigitalInvoices" && r.reference === receipt.value.reference,
			)
		: undefined,
);
const receiptQr = computed(() => {
	if (!receipt.value) return "";
	const mode = receipt.value.profile?.digitalMode || props.settings.digitalMode;
	if (mode !== "FBR" && mode !== "PRA") return "";
	return digitalQrText(
		receipt.value,
		{ ...props.settings, digitalMode: mode },
		digitalRow.value?.authorityNumber || "",
	);
});
const receiptDelivery = ref({ address: "", rider: "", charges: "0" });
async function createReceiptDelivery() {
	await run(async () => {
		const result = await props.host.standalone!({
			op: "billing",
			revision: book.value.revision,
			deliveryCreate: {
				saleRef: receipt.value.reference,
				customer: receipt.value.customer,
				address: receiptDelivery.value.address,
				rider: receiptDelivery.value.rider,
				charges: receiptDelivery.value.charges,
				method: props.settings.cash,
			},
		});
		if (result.error || !result.value) throw Error(result.error || "Unable to create delivery.");
		const value = result.value as any;
		book.value.revision = value.revision;
		book.value.entries.push(value.delivery);
		notice.value = "Delivery " + value.delivery.reference + " created (Pending).";
		receiptDelivery.value = { address: "", rider: "", charges: "0" };
	});
}
const outstanding = computed(() =>
	sale.value.customer ? (book.value.customerBalances?.[sale.value.customer] ?? 0) : 0,
);
const creditBalance = computed(() => {
	const change = (totals.value as { value?: { change: number } }).value?.change;
	return change != null && change < 0 ? -change : 0;
});

// Held sales survive a reload on this device (per store + role).
interface HeldSale {
	at: number;
	customer: string;
	items: number;
	total: number;
	sale: ReturnType<typeof blank>;
}
const heldKey = `pos-held-${props.settings.company}-${props.admin ? "admin" : "cashier"}`;
const held = ref<HeldSale[]>([]);
try {
	held.value = JSON.parse(localStorage.getItem(heldKey) || "[]");
} catch {
	held.value = [];
}
function persistHeld() {
	try {
		localStorage.setItem(heldKey, JSON.stringify(held.value));
	} catch {
		/* in-memory only */
	}
}
function holdSale() {
	if (!sale.value.lines.length) return;
	held.value.unshift({
		at: Date.now(),
		customer: catalog.value.customer,
		items: sale.value.lines.length,
		total: (totals.value as { value?: { total: number } }).value?.total || 0,
		sale: JSON.parse(JSON.stringify(sale.value)),
	});
	persistHeld();
	sale.value = blank();
	panel.value = "";
	focusSearch();
}
function recallSale(index: number) {
	if (sale.value.lines.length) {
		error.value = "Current cart is not empty. Hold or clear it before recalling.";
		return;
	}
	const [entry] = held.value.splice(index, 1);
	if (!entry) return;
	sale.value = { ...blank(), ...entry.sale };
	persistHeld();
	error.value = "";
	focusSearch();
}
function deleteHeld(index: number) {
	held.value.splice(index, 1);
	persistHeld();
}

const customerSearch = ref<InstanceType<typeof CustomerTypeahead>>();
function payNow() {
	const value = (totals.value as { value?: { change: number } }).value;
	if (
		!sale.value.lines.length ||
		!value ||
		(value.change < 0 && !sale.value.credit) ||
		(props.settings.requireShift && !book.value?.shift)
	)
		return;
	void load(true);
}
function shortcuts(event: KeyboardEvent) {
	if (receipt.value || !book.value) return;
	if (event.key === "F2") {
		event.preventDefault();
		if (sale.value.lines.length) togglePanel("discount");
	} else if (event.key === "F4") {
		event.preventDefault();
		customerSearch.value?.focus();
	} else if (event.key === "F6") {
		event.preventDefault();
		holdSale();
	} else if (event.key === "F9") {
		event.preventDefault();
		payNow();
	}
}
onMounted(async () => {
	window.addEventListener("keydown", shortcuts);
	await load();
	if (props.quoteLoad) {
		await convertQuote(props.quoteLoad);
		emit("quoteLoaded");
	}
	if (props.layawayLoad) {
		completeLayaway(props.layawayLoad);
		emit("layawayLoaded");
	}
});
onBeforeUnmount(() => window.removeEventListener("keydown", shortcuts));
</script>
<template>
	<fieldset :disabled="busy" class="billing">
		<p role="status" class="sa-notice" v-if="notice">{{ notice }}</p>
		<p role="alert" class="sa-alert" v-if="error">
			<v-icon icon="mdi-alert-circle-outline" />{{ error }}
		</p>

		<!-- Receipt / refund -->
		<template v-if="receipt">
			<div class="sa-receipt-wrap">
				<div class="sa-slip">
					<pre
						class="sa-receipt"
						:class="{
							'sa-receipt--58': (receipt.profile?.paperWidth || settings.paperWidth) === '58',
							'sa-receipt--small':
								(receipt.profile?.receiptFontSize || settings.receiptFontSize) === 'small',
							'sa-receipt--large':
								(receipt.profile?.receiptFontSize || settings.receiptFontSize) === 'large',
						}"
						>{{ receiptText(receipt) }}</pre
					>
					<QrCode
						v-if="receiptQr"
						:text="receiptQr"
						:caption="
							digitalRow?.authorityNumber
								? (receipt.profile?.digitalMode || settings.digitalMode) +
									' invoice ' +
									digitalRow.authorityNumber
								: 'Digital invoice queued · ' + receipt.reference
						"
					/>
				</div>
				<section class="sa-card">
					<div class="sa-card-head">
						<h2 class="sa-section-title"><v-icon icon="mdi-receipt-text-outline" />Receipt</h2>
						<span class="sa-chip sa-chip--ok">
							<v-icon icon="mdi-check-circle-outline" />Saved locally
						</span>
					</div>
					<button class="sa-btn sa-btn--block sa-btn--lg" @click="run(print)">
						<v-icon icon="mdi-printer-outline" />Print receipt
					</button>
					<button
						v-if="host.receiptPrinters"
						class="sa-btn sa-btn--ghost sa-btn--block"
						@click="
							run(async () => {
								printers = await host.receiptPrinters!();
							})
						"
					>
						Find QZ printers
					</button>
					<label v-if="printers.length" class="sa-field"
						>Printer<select v-model="printer" aria-label="Printer">
							<option value="">System printer</option>
							<option v-for="p in printers" :key="p">{{ p }}</option>
						</select></label
					>
					<details
						v-if="(admin || settings.cashierCanRefund) && receipt.kind === 'Sale'"
						class="sa-details"
					>
						<summary><v-icon icon="mdi-undo-variant" />Return items</summary>
						<div class="sa-details-body">
							<template v-if="!preview">
								<label class="sa-field" v-for="(line, i) in receipt.lines" :key="i"
									>{{ line.name }} · {{ line.quantity }} {{ line.unit }} sold
									<input
										v-model="quantities[i]"
										aria-label="Return quantity"
										inputmode="decimal"
										placeholder="0"
								/></label>
								<label class="sa-field"
									>Return reason<input v-model="reason" maxlength="120"
								/></label>
								<button class="sa-btn" @click="processRefund()">Review refund</button>
							</template>
							<template v-else>
								<div class="sa-slip">
									<pre
										class="sa-receipt"
										:class="{
											'sa-receipt--58':
												(preview.profile?.paperWidth || settings.paperWidth) === '58',
											'sa-receipt--small':
												(preview.profile?.receiptFontSize ||
													settings.receiptFontSize) === 'small',
											'sa-receipt--large':
												(preview.profile?.receiptFontSize ||
													settings.receiptFontSize) === 'large',
										}"
										>{{ receiptText(preview) }}</pre
									>
								</div>
								<div class="sa-btn-row">
									<button class="sa-btn" @click="processRefund(true)">
										Confirm refund and restock
									</button>
									<button class="sa-btn sa-btn--ghost" @click="preview = null">
										Edit refund
									</button>
								</div>
							</template>
						</div>
					</details>
					<p v-if="digitalRow" class="sa-help" style="margin: 0">
						{{ digitalRow.mode }} digital invoice: {{ digitalRow.status
						}}{{ digitalRow.authorityNumber ? " · " + digitalRow.authorityNumber : "" }}.
						Retry from Settings → Digital invoicing if it is pending or failed.
					</p>
					<details v-if="receipt.kind === 'Sale'" class="sa-details">
						<summary><v-icon icon="mdi-truck-delivery-outline" />Create delivery order</summary>
						<div class="sa-details-body">
							<label class="sa-field"
								>Delivery address<input v-model="receiptDelivery.address" maxlength="200" placeholder="Street, area, city" /></label>
							<div class="sa-grid">
								<label class="sa-field"
									>Rider<input v-model="receiptDelivery.rider" maxlength="80" /></label>
								<label class="sa-field"
									>Delivery charges<input v-model="receiptDelivery.charges" inputmode="decimal" /></label>
							</div>
							<button class="sa-btn" @click="createReceiptDelivery">Create delivery order</button>
						</div>
					</details>
					<button
						class="sa-btn sa-btn--soft sa-btn--block"
						@click="
							resetRefund();
							load();
						"
					>
						<v-icon icon="mdi-plus" />New sale
					</button>
				</section>
			</div>
		</template>

		<!-- Billing -->
		<template v-else-if="book">
			<p v-if="settings.requireShift && !book.shift" class="sa-alert" role="alert">
				<v-icon icon="mdi-clock-alert-outline" />No open shift. Open a shift before billing.
			</p>
			<div class="sa-billing">
				<section class="sa-catalog">
					<div class="sa-search">
						<v-icon icon="mdi-barcode-scan" />
						<input
							ref="searchInput"
							type="search"
							v-model="search"
							placeholder="Item, name or barcode"
							autocomplete="off"
							@keydown.enter.prevent="scan"
							@keydown.esc="search = ''"
						/>
					</div>
					<div class="sa-btn-row">
						<span class="sa-chip"><v-icon icon="mdi-tag-outline" />{{ catalog.list }}</span>
						<span class="sa-chip"><v-icon icon="mdi-warehouse" />{{ settings.warehouse }}</span>
						<span class="sa-chip">{{ settings.currencySymbol || settings.currency }}</span>
						<span class="sa-help">{{ matches.length }} shown · scan or tap an item</span>
					</div>

					<div v-if="categories.length" class="sa-action-chips" aria-label="Categories">
						<button
							type="button"
							class="sa-action-chip"
							:class="{ 'sa-action-chip--active': !category }"
							@click="category = ''"
						>
							All
						</button>
						<button
							v-for="name in categories"
							:key="name"
							type="button"
							class="sa-action-chip"
							:class="{ 'sa-action-chip--active': category === name }"
							@click="category = category === name ? '' : name"
						>
							{{ name }}
						</button>
					</div>

					<div v-if="matches.length" class="sa-products">
						<button
							v-for="r in matches"
							:key="JSON.stringify([r.item, r.unit])"
							class="sa-product"
							@click="add(r)"
						>
							<span class="sa-product-top">
								<span class="sa-product-badge">{{ (r.name || r.item).charAt(0) }}</span>
								<span
									class="sa-product-stock"
									:class="{ 'sa-product-stock--low': Number(r.available) <= 5 }"
									>Stock {{ r.available }} {{ r.base }}</span
								>
							</span>
							<span class="sa-product-name">{{ r.name }}</span>
							<span class="sa-product-meta">{{ r.item }} · per {{ r.unit }}</span>
							<span class="sa-product-price"
								>{{ r.rate }} <small>/ {{ r.unit }}</small></span
							>
						</button>
					</div>
					<div v-else class="sa-card sa-empty">
						<v-icon icon="mdi-package-variant-closed" />
						<p style="margin: 0">No matching prices. Check Records → Prices.</p>
					</div>

					<section v-if="held.length" class="sa-card">
						<div class="sa-card-head">
							<h3 class="sa-section-title">
								<v-icon icon="mdi-pause-circle-outline" />Held sales · {{ held.length }}
							</h3>
						</div>
						<div class="sa-rows">
							<div v-for="(h, i) in held" :key="h.at" class="sa-row-item">
								<span>
									{{ h.customer }} · {{ h.items }} {{ h.items === 1 ? "item" : "items" }} ·
									{{ new Date(h.at).toLocaleTimeString() }}
								</span>
								<strong>{{ money(h.total) }}</strong>
								<span class="sa-btn-row">
									<button
										type="button"
										class="sa-btn sa-btn--soft sa-btn--sm"
										@click="recallSale(i)"
									>
										Recall
									</button>
									<button
										type="button"
										class="sa-btn sa-btn--ghost sa-btn--sm"
										aria-label="Delete held sale"
										@click="deleteHeld(i)"
									>
										<v-icon icon="mdi-delete-outline" />
									</button>
								</span>
							</div>
						</div>
					</section>

					<details class="sa-details">
						<summary>
							<v-icon icon="mdi-receipt-text-outline" />Receipts · {{ book.history.length }}
						</summary>
						<div class="sa-details-body">
							<div class="sa-search-inline">
								<v-icon icon="mdi-magnify" />
								<input
									v-model="receiptQuery"
									type="search"
									placeholder="Search receipts by reference or customer"
									aria-label="Search receipts"
								/>
							</div>
							<div v-if="filteredReceipts.length" class="sa-receipt-list">
								<button
									v-for="r in filteredReceipts"
									:key="r.reference"
									class="sa-receipt-row"
									@click="receipt = r"
								>
									<span>
										{{ r.reference }} · {{ r.date }} · {{ r.customer }}
										<small>{{ r.kind || "Sale" }}</small>
									</span>
									<strong>{{ money(r.total) }}</strong>
								</button>
							</div>
							<p v-else class="sa-help">
								{{
									receiptQuery
										? "No matching receipts."
										: "No receipts yet. Completed sales will appear here."
								}}
							</p>
							<div v-if="book.history.length > pageSize" class="sa-btn-row">
								<button
									class="sa-btn sa-btn--ghost sa-btn--sm"
									:disabled="receiptPage === 0"
									@click="receiptPage--"
								>
									Newer receipts
								</button>
								<button
									class="sa-btn sa-btn--ghost sa-btn--sm"
									:disabled="(receiptPage + 1) * pageSize >= book.history.length"
									@click="receiptPage++"
								>
									Older receipts
								</button>
							</div>
						</div>
					</details>
				</section>

				<aside class="sa-card sa-cart">
					<div class="sa-cart-head">
						<h2 class="sa-section-title"><v-icon icon="mdi-cart-outline" />Current sale</h2>
						<span class="sa-chip"
							>{{ sale.lines.length }} {{ sale.lines.length === 1 ? "item" : "items"
							}}{{ sale.lines.length ? ` · Qty ${totalQuantity}` : "" }}</span
						>
					</div>

					<div class="sa-cart-customer">
						<CustomerTypeahead
							ref="customerSearch"
							v-model="sale.customer"
							:host="host"
							:customers="customers"
							:balances="book.customerBalances || {}"
							:history="book.history || []"
							:revision="book.revision"
							:walk-in="settings.customer"
							:precision="settings.precision"
							:disabled="!!sale.lines.length"
							@saved="onCustomerSaved"
						/>
						<div
							v-if="warehouses.length > 1 || branches.length"
							class="sa-grid"
							style="margin-top: 8px"
						>
							<label v-if="warehouses.length > 1" class="sa-field"
								>Warehouse
								<select v-model="sale.warehouse" aria-label="Warehouse">
									<option v-for="w in warehouses" :key="w">{{ w }}</option>
								</select>
							</label>
							<label v-if="branches.length" class="sa-field"
								>Branch
								<select v-model="sale.branch" aria-label="Branch">
									<option value="">No branch</option>
									<option v-for="b in branches" :key="b">{{ b }}</option>
								</select>
							</label>
						</div>
						<p v-if="sale.customer" class="sa-help" style="margin: 6px 0 0">
							Outstanding (udhaar):
							<strong :class="{ 'sa-owing': outstanding > 0 }">{{ money(outstanding) }}</strong>
							<template v-if="selectedCustomer?.creditLimit">
								· Limit {{ money(Number(selectedCustomer.creditLimit)) }}</template
							>
						</p>
						<p v-if="sale.layawayRef" class="sa-help" style="margin: 6px 0 0">
							Layaway {{ sale.layawayRef }} · deposit applied
							<strong>{{ money(Number(sale.layawayAmount)) }}</strong>
						</p>
					</div>
					<div ref="cartBody" class="sa-cart-body">
						<div v-if="!sale.lines.length" class="sa-empty">
							<v-icon icon="mdi-cart-outline" />
							<p style="margin: 0">
								Cart is empty.<br />Scan a barcode or tap an item to begin.
							</p>
						</div>
						<div
							v-for="(l, i) in sale.lines"
							:key="i"
							class="sa-line"
							:class="{ 'sa-line--new': i === 0 && justAdded }"
						>
							<div class="sa-line-main">
								<div class="sa-line-name">{{ lineName(l) }}</div>
								<div class="sa-line-meta">{{ l.item }} · per {{ l.unit }}</div>
							</div>
							<label v-if="lineSerialTracked(l)" class="sa-field sa-line-serials">
							Serial numbers
							<input
								v-model="l.serials"
								aria-label="Serial numbers"
								placeholder="One per unit, comma-separated"
							/>
						</label>
						<span class="sa-qty">
								<button type="button" aria-label="Decrease quantity" @click="step(l, -1)">
									−
								</button>
								<input aria-label="Quantity" inputmode="decimal" v-model="l.quantity" />
								<button type="button" aria-label="Increase quantity" @click="step(l, 1)">
									+
								</button>
							</span>
							<span class="sa-line-amount">{{
								totals.value ? money(totals.value.lines[i].amount) : "—"
							}}</span>
							<button
								class="sa-line-remove sa-line-remove--icon"
								aria-label="Remove"
								title="Remove"
								@click="sale.lines.splice(i, 1)"
							>
								<v-icon icon="mdi-delete-outline" /><span class="sa-sr-only">Remove</span>
							</button>
						</div>
					</div>

					<div class="sa-cart-foot">
						<div class="sa-action-chips">
							<button
								type="button"
								class="sa-action-chip"
								:class="{ 'sa-action-chip--active': hasDiscount || panel === 'discount' }"
								:disabled="!sale.lines.length"
								@click="togglePanel('discount')"
							>
								<v-icon icon="mdi-tag-outline" />{{
									hasDiscount
										? `Discount ${sale.percent ? sale.discount + "%" : money(Number(sale.discount))}`
										: "Add discount"
								}}
							</button>
							<button
								type="button"
								class="sa-action-chip"
								:class="{ 'sa-action-chip--active': hasTax || panel === 'tax' }"
								:disabled="!sale.lines.length"
								@click="togglePanel('tax')"
							>
								<v-icon icon="mdi-percent-outline" />{{ settings.taxName || "Tax"
								}}{{ hasTax ? ` · ${sale.tax}%` : "" }}
							</button>
							<button
								v-if="settings.bank"
								type="button"
								class="sa-action-chip"
								:class="{ 'sa-action-chip--active': hasBank || panel === 'split' }"
								:disabled="!sale.lines.length"
								@click="togglePanel('split')"
							>
								<v-icon icon="mdi-bank-outline" />{{
									hasBank ? `${settings.bank} ${money(Number(sale.bank))}` : "Split payment"
								}}
							</button>
							<button
								v-if="sale.customer"
								type="button"
								class="sa-action-chip"
								:class="{ 'sa-action-chip--active': sale.credit }"
								:disabled="!sale.lines.length"
								@click="sale.credit = !sale.credit"
							>
								<v-icon icon="mdi-book-open-variant" />Credit sale
							</button>
							<button
								type="button"
								class="sa-action-chip"
								:disabled="!sale.lines.length"
								@click="holdSale"
							>
								<v-icon icon="mdi-pause-circle-outline" />Hold sale
							</button>
							<button
								v-if="promotions.length"
								type="button"
								class="sa-action-chip"
								:class="{
									'sa-action-chip--active': !!sale.promotion || panel === 'promotion',
								}"
								:disabled="!sale.lines.length"
								@click="togglePanel('promotion')"
							>
								<v-icon icon="mdi-ticket-percent-outline" />{{
									activePromotion ? activePromotion.name : "Promotion"
								}}
							</button>
							<button
								v-if="settings.loyaltyEnabled && sale.customer"
								type="button"
								class="sa-action-chip"
								:class="{
									'sa-action-chip--active': sale.loyaltyRedeem > 0 || panel === 'loyalty',
								}"
								:disabled="!sale.lines.length"
								@click="togglePanel('loyalty')"
							>
								<v-icon icon="mdi-star-outline" />Loyalty · {{ loyaltyBalance }} pts
							</button>
							<button
								type="button"
								class="sa-action-chip"
								:disabled="!sale.lines.length"
								@click="saveQuote"
							>
								<v-icon icon="mdi-file-document-outline" />Save quote
							</button>
							<button
								type="button"
								class="sa-action-chip"
								:class="{ 'sa-action-chip--active': hasGift || panel === 'gift' }"
								@click="togglePanel('gift')"
							>
								<v-icon icon="mdi-gift-outline" />{{
									hasGift ? `Gift card ${money(Number(sale.gift))}` : "Gift card"
								}}
							</button>
							<button
								v-if="sale.customer"
								type="button"
								class="sa-action-chip"
								:class="{ 'sa-action-chip--active': panel === 'layaway' || !!sale.layawayRef }"
								@click="togglePanel('layaway')"
							>
								<v-icon icon="mdi-package-variant-closed" />Layaway{{
									activeLayaways.length ? ` · ${activeLayaways.length} held` : ""
								}}
							</button>
							<button
								v-if="sale.customer && sale.credit"
								type="button"
								class="sa-action-chip"
								:class="{ 'sa-action-chip--active': !!sale.installment || panel === 'installment' }"
								:disabled="!sale.lines.length"
								@click="togglePanel('installment')"
							>
								<v-icon icon="mdi-calendar-clock-outline" />{{
									sale.installment
										? `Qist · ${sale.installment.count} ${sale.installment.frequency.toLowerCase()}`
										: "Installments"
								}}
							</button>
							<button
								type="button"
								class="sa-action-chip"
								:class="{ 'sa-action-chip--active': !!sale.delivery || panel === 'delivery' }"
								:disabled="!sale.lines.length"
								@click="togglePanel('delivery')"
							>
								<v-icon icon="mdi-truck-delivery-outline" />{{
									sale.delivery ? "Delivery booked" : "Delivery"
								}}
							</button>
						</div>

						<div v-if="panel === 'discount'" class="sa-panel">
							<div class="sa-panel-head">
								<strong>Add discount</strong>
								<button
									type="button"
									class="sa-panel-close"
									aria-label="Close discount"
									@click="panel = ''"
								>
									<v-icon icon="mdi-close" />
								</button>
							</div>
							<div class="sa-segmented" role="group" aria-label="Discount type">
								<button
									type="button"
									:class="{ 'sa-segmented--on': draftPercent }"
									@click="draftPercent = true"
								>
									Percentage %
								</button>
								<button
									type="button"
									:class="{ 'sa-segmented--on': !draftPercent }"
									@click="draftPercent = false"
								>
									Amount {{ settings.currency }}
								</button>
							</div>
							<div v-if="draftPercent" class="sa-quick-chips">
								<button
									v-for="pct in [5, 10, 15, 20]"
									:key="pct"
									type="button"
									:class="{ 'sa-quick-chip--on': draftDiscount === String(pct) }"
									@click="draftDiscount = String(pct)"
								>
									{{ pct }}%
								</button>
							</div>
							<label class="sa-field"
								>Discount<input
									inputmode="decimal"
									v-model="draftDiscount"
									:placeholder="draftPercent ? '0 %' : '0'"
									@keydown.enter.prevent="applyDiscount"
							/></label>
							<label v-if="needsAdminPin" class="sa-field"
								>Admin PIN<input
									v-model="adminPinInput"
									type="password"
									inputmode="numeric"
									autocomplete="off"
									placeholder="Manager approval PIN"
							/></label>
							<p v-if="draftSaving > 0" class="sa-panel-note">
								Customer saves <strong>−{{ money(draftSaving) }}</strong>
							</p>
							<div class="sa-panel-actions">
								<button
									v-if="hasDiscount"
									type="button"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="removeDiscount"
								>
									Remove
								</button>
								<button
									type="button"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="panel = ''"
								>
									Cancel
								</button>
								<button type="button" class="sa-btn sa-btn--sm" @click="applyDiscount">
									Apply discount
								</button>
							</div>
						</div>

						<div v-else-if="panel === 'tax'" class="sa-panel">
							<div class="sa-panel-head">
								<strong>{{ settings.taxName || "Tax" }}</strong>
								<button
									type="button"
									class="sa-panel-close"
									aria-label="Close tax"
									@click="panel = ''"
								>
									<v-icon icon="mdi-close" />
								</button>
							</div>
							<label class="sa-field"
								>{{ settings.taxName || "Tax" }} % after discount<input
									inputmode="decimal"
									v-model="draftTax"
									placeholder="0 %"
									@keydown.enter.prevent="applyTax"
							/></label>
							<div class="sa-panel-actions">
								<button
									v-if="hasTax"
									type="button"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="removeTax"
								>
									Remove
								</button>
								<button
									type="button"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="panel = ''"
								>
									Cancel
								</button>
								<button type="button" class="sa-btn sa-btn--sm" @click="applyTax">
									Apply tax
								</button>
							</div>
						</div>

						<div v-else-if="panel === 'split' && settings.bank" class="sa-panel">
							<div class="sa-panel-head">
								<strong>Split payment</strong>
								<button
									type="button"
									class="sa-panel-close"
									aria-label="Close split payment"
									@click="panel = ''"
								>
									<v-icon icon="mdi-close" />
								</button>
							</div>
							<label class="sa-field"
								>{{ settings.bank }}<input inputmode="decimal" v-model="sale.bank"
							/></label>
							<p v-if="totals.value" class="sa-panel-note">
								Remaining in {{ settings.cash }}:
								<strong>{{ money(totals.value.due) }}</strong>
							</p>
							<div class="sa-panel-actions">
								<button
									v-if="hasBank"
									type="button"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="sale.bank = '0'"
								>
									Remove
								</button>
								<button type="button" class="sa-btn sa-btn--sm" @click="panel = ''">
									Done
								</button>
							</div>
						</div>

						<div v-else-if="panel === 'promotion'" class="sa-panel">
							<div class="sa-panel-head">
								<strong>Promotion</strong>
								<button
									type="button"
									class="sa-panel-close"
									aria-label="Close promotion"
									@click="panel = ''"
								>
									<v-icon icon="mdi-close" />
								</button>
							</div>
							<p class="sa-panel-note">A promotion replaces the manual discount.</p>
							<div class="sa-rows">
								<button
									v-for="promo in promotions"
									:key="promo.code"
									type="button"
									class="sa-btn sa-btn--soft sa-btn--block"
									@click="applyPromotion(promo.code)"
								>
									{{ promo.name }} ·
									{{
										promo.type === "percent"
											? promo.value + "% off"
											: money(Number(promo.value)) + " off"
									}}
									<template v-if="promo.minSubtotal">
										· min {{ money(Number(promo.minSubtotal)) }}</template
									>
								</button>
							</div>
							<div class="sa-panel-actions">
								<button
									v-if="sale.promotion"
									type="button"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="
										sale.promotion = '';
										panel = '';
									"
								>
									Remove
								</button>
								<button
									type="button"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="panel = ''"
								>
									Cancel
								</button>
							</div>
						</div>

						<div v-else-if="panel === 'loyalty'" class="sa-panel">
							<div class="sa-panel-head">
								<strong>Loyalty points</strong>
								<button
									type="button"
									class="sa-panel-close"
									aria-label="Close loyalty"
									@click="panel = ''"
								>
									<v-icon icon="mdi-close" />
								</button>
							</div>
							<p class="sa-panel-note">
								Balance <strong>{{ loyaltyBalance }} pts</strong> · 1 pt =
								{{ money(Number(settings.loyaltyPointValue || 0)) }}
							</p>
							<label class="sa-field"
								>Redeem points<input
									v-model="draftLoyalty"
									inputmode="numeric"
									placeholder="0"
									@keydown.enter.prevent="applyLoyalty"
							/></label>
							<div class="sa-panel-actions">
								<button
									v-if="sale.loyaltyRedeem"
									type="button"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="
										sale.loyaltyRedeem = 0;
										panel = '';
									"
								>
									Remove
								</button>
								<button
									type="button"
									class="sa-btn sa-btn--ghost sa-btn--sm"
									@click="panel = ''"
								>
									Cancel
								</button>
								<button type="button" class="sa-btn sa-btn--sm" @click="applyLoyalty">
									Apply points
								</button>
							</div>
						</div>

						<div v-if="panel === 'gift'" class="sa-panel">
							<div class="sa-panel-head">
								<strong>Gift card</strong>
								<button type="button" class="sa-panel-close" aria-label="Close gift card" @click="panel = ''">
									<v-icon icon="mdi-close" />
								</button>
							</div>
							<label class="sa-field"
								>Gift card code<input
									v-model="draftGiftCode"
									autocomplete="off"
									placeholder="GC-…"
									@keydown.enter.prevent="checkGiftCard"
							/></label>
							<div class="sa-panel-actions" style="justify-content: flex-start">
								<button type="button" class="sa-btn sa-btn--soft sa-btn--sm" @click="checkGiftCard">
									Check balance
								</button>
							</div>
							<p v-if="giftCheck" class="sa-panel-note">
								{{ giftCheck.code }} · {{ giftCheck.status }} · balance
								<strong>{{ money(giftCheck.balance) }}</strong>
							</p>
							<label class="sa-field"
								>Redeem amount<input
									v-model="draftGiftAmount"
									inputmode="decimal"
									placeholder="0"
							/></label>
							<div class="sa-panel-actions">
								<button v-if="hasGift" type="button" class="sa-btn sa-btn--ghost sa-btn--sm" @click="removeGift">
									Remove
								</button>
								<button type="button" class="sa-btn sa-btn--ghost sa-btn--sm" @click="panel = ''">Cancel</button>
								<button type="button" class="sa-btn sa-btn--sm" :disabled="!sale.lines.length" @click="applyGift">
									Apply gift card
								</button>
							</div>
							<label class="sa-field"
								>Issue new gift card (amount)<input
									v-model="draftGiftIssue"
									inputmode="decimal"
									placeholder="0"
							/></label>
							<div class="sa-panel-actions" style="justify-content: flex-start">
								<button type="button" class="sa-btn sa-btn--soft sa-btn--sm" @click="issueGiftCard">
									Issue gift card
								</button>
							</div>
						</div>

						<div v-else-if="panel === 'layaway'" class="sa-panel">
							<div class="sa-panel-head">
								<strong>Layaway</strong>
								<button type="button" class="sa-panel-close" aria-label="Close layaway" @click="panel = ''">
									<v-icon icon="mdi-close" />
								</button>
							</div>
							<div v-if="activeLayaways.length" class="sa-rows">
								<div v-for="row in activeLayaways" :key="row.reference" class="sa-row-item">
									<span>
										{{ row.reference }} · total {{ money(Number(row.total)) }}
										<small>deposit held {{ money(row.depositBalance) }} · {{ row.lines.length }} item(s)</small>
									</span>
									<button type="button" class="sa-btn sa-btn--soft sa-btn--sm" @click="completeLayaway(row)">
										Complete
									</button>
								</div>
							</div>
							<p v-else class="sa-panel-note">No held layaway for this customer.</p>
							<template v-if="sale.lines.length && !sale.layawayRef">
								<label class="sa-field"
									>Deposit<input v-model="draftLayawayDeposit" inputmode="decimal" placeholder="0" /></label>
								<label class="sa-field"
									>Deposit method<select v-model="draftLayawayMethod">
										<option>{{ settings.cash }}</option>
										<option v-if="settings.bank">{{ settings.bank }}</option>
									</select></label>
								<p class="sa-panel-note">
									Hold this cart against a deposit. Stock is reserved, not deducted, until completion.
								</p>
								<div class="sa-panel-actions">
									<button type="button" class="sa-btn sa-btn--ghost sa-btn--sm" @click="panel = ''">Cancel</button>
									<button type="button" class="sa-btn sa-btn--sm" @click="holdLayaway">Hold as layaway</button>
								</div>
							</template>
						</div>

						<div v-else-if="panel === 'installment'" class="sa-panel">
							<div class="sa-panel-head">
								<strong>Installments (qist)</strong>
								<button type="button" class="sa-panel-close" aria-label="Close installments" @click="panel = ''">
									<v-icon icon="mdi-close" />
								</button>
							</div>
							<p class="sa-panel-note">
								The udhaar balance of this credit sale is split into a payment schedule. Payments are recorded in Operations.
							</p>
							<div class="sa-grid">
								<label class="sa-field"
									>Installments<input v-model.number="draftInstallment.count" type="number" min="2" max="60" /></label>
								<label class="sa-field"
									>Frequency<select v-model="draftInstallment.frequency">
										<option>Monthly</option>
										<option>Weekly</option>
									</select></label>
								<label class="sa-field"
									>First due date<input v-model="draftInstallment.firstDue" type="date" /></label>
							</div>
							<div class="sa-panel-actions">
								<button v-if="sale.installment" type="button" class="sa-btn sa-btn--ghost sa-btn--sm" @click="sale.installment = null; panel = ''">
									Remove
								</button>
								<button type="button" class="sa-btn sa-btn--ghost sa-btn--sm" @click="panel = ''">Cancel</button>
								<button type="button" class="sa-btn sa-btn--sm" @click="applyInstallment">Apply installments</button>
							</div>
						</div>

						<div v-else-if="panel === 'delivery'" class="sa-panel">
							<div class="sa-panel-head">
								<strong>Home delivery</strong>
								<button type="button" class="sa-panel-close" aria-label="Close delivery" @click="panel = ''">
									<v-icon icon="mdi-close" />
								</button>
							</div>
							<label class="sa-field"
								>Delivery address<input v-model="draftDelivery.address" maxlength="200" :placeholder="selectedCustomer?.address || 'Street, area, city'" /></label>
							<div class="sa-grid">
								<label class="sa-field"
									>Rider<input v-model="draftDelivery.rider" maxlength="80" placeholder="Rider name" /></label>
								<label class="sa-field"
									>Delivery charges<input v-model="draftDelivery.charges" inputmode="decimal" placeholder="0" /></label>
							</div>
							<p class="sa-panel-note">Charges are collected with the order and booked as delivery income.</p>
							<div class="sa-panel-actions">
								<button v-if="sale.delivery" type="button" class="sa-btn sa-btn--ghost sa-btn--sm" @click="sale.delivery = null; panel = ''">
									Remove
								</button>
								<button type="button" class="sa-btn sa-btn--ghost sa-btn--sm" @click="panel = ''">Cancel</button>
								<button type="button" class="sa-btn sa-btn--sm" @click="applyDelivery">Book delivery</button>
							</div>
						</div>

						<div v-if="totals.value" class="sa-totals">
							<div>
								<span>Subtotal</span><strong>{{ money(totals.value.gross) }}</strong>
							</div>
							<div v-if="totals.value.discount > 0" class="sa-totals-discount">
								<span>
									{{
										activePromotion
											? activePromotion.name
											: "Discount" + (sale.percent ? ` (${sale.discount}%)` : "")
									}}{{ sale.loyaltyRedeem ? ` · ${sale.loyaltyRedeem} pts` : "" }}
									<button
										type="button"
										class="sa-line-remove"
										aria-label="Remove discount"
										@click="removeDiscount"
									>
										<v-icon icon="mdi-close" />
									</button>
								</span>
								<strong>−{{ money(totals.value.discount) }}</strong>
							</div>
							<div v-if="totals.value.tax > 0">
								<span>
									{{ settings.taxName || "Tax" }} ({{ sale.tax }}%)
									<button
										type="button"
										class="sa-line-remove"
										aria-label="Remove tax"
										@click="removeTax"
									>
										<v-icon icon="mdi-close" />
									</button>
								</span>
								<strong>{{ money(totals.value.tax) }}</strong>
							</div>
							<div v-if="totals.value.gift > 0">
								<span>Gift card {{ sale.giftCard }}</span>
								<strong>−{{ money(totals.value.gift) }}</strong>
							</div>
							<div v-if="totals.value.layawayAmount > 0">
								<span>Layaway deposit</span>
								<strong>−{{ money(totals.value.layawayAmount) }}</strong>
							</div>
							<div v-if="creditBalance > 0" class="sa-totals-owing">
								<span>Balance due (udhaar)</span><strong>{{ money(creditBalance) }}</strong>
							</div>
							<div v-else-if="sale.cash.trim() && totals.value.change !== 0">
								<span>Change</span><strong>{{ money(totals.value.change) }}</strong>
							</div>
						</div>
						<p v-else-if="sale.lines.length" class="sa-alert" role="alert">
							<v-icon icon="mdi-alert-circle-outline" />{{ totals.error }}
						</p>

						<div v-if="sale.lines.length" class="sa-tender">
							<label class="sa-field sa-tender-field"
								>{{ settings.cash }} received<input
									inputmode="decimal"
									v-model="sale.cash"
									:placeholder="totals.value ? money(totals.value.due) : 'Exact'"
							/></label>
							<div v-if="tenderOptions.length" class="sa-quick-chips sa-tender-chips">
								<button
									v-for="(amount, i) in tenderOptions"
									:key="amount"
									type="button"
									:class="{ 'sa-quick-chip--on': sale.cash === String(amount) }"
									@click="sale.cash = String(amount)"
								>
									{{ i === 0 ? "Exact" : money(amount) }}
								</button>
							</div>
						</div>

						<div class="sa-pay-row">
							<div v-if="totals.value" class="sa-grand">
								<small>Total</small>
								<strong>{{ money(totals.value.total) }}</strong>
							</div>
							<button
								class="sa-btn sa-pay"
								:disabled="
									!sale.lines.length ||
									!totals.value ||
									(totals.value.change < 0 && !sale.credit) ||
									(settings.requireShift && !book.shift)
								"
								@click="payNow"
							>
								<v-icon icon="mdi-cash" />{{
									sale.credit && creditBalance > 0 ? "Save credit sale" : "Pay"
								}}
								{{ totals.value ? money(totals.value.total) : "" }}
								{{ settings.currencySymbol || settings.currency }}
							</button>
						</div>
						<button class="sa-btn sa-btn--ghost sa-btn--sm sa-btn--block" @click="load()">
							Clear and reload
						</button>
					</div>
				</aside>
			</div>
			<p class="sa-help sa-shortcuts">
				<kbd>F2</kbd> Discount · <kbd>F4</kbd> Customer · <kbd>F6</kbd> Hold sale · <kbd>F9</kbd> Pay
				· <kbd>Esc</kbd> Clear search
			</p>
		</template>

		<div v-else class="sa-card">
			<p class="sa-loading" role="status"><span class="sa-spinner" />Opening billing…</p>
			<button class="sa-btn sa-btn--ghost" @click="load()">Clear and reload</button>
		</div>
	</fieldset>
</template>
<style scoped>
.billing {
	min-width: 0;
	border: 0;
	padding: 0;
	margin: 0;
	display: grid;
	gap: 16px;
}
@media print {
	:global(body:has(.billing pre) *) {
		visibility: hidden;
	}
	.billing pre,
	.billing .sa-qr,
	.billing .sa-qr * {
		visibility: visible !important;
		position: absolute;
		top: 0;
		left: 0;
		width: 100%;
		padding: 0;
		box-shadow: none;
		border: 0;
	}
}
</style>
