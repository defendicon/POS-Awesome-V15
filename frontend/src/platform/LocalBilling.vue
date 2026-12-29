<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, onBeforeUnmount, nextTick } from "vue";
import type { TerminalHost } from "./terminalHost";
import { catalogue, quote, receiptText } from "../offline/terminal/billing.mjs";
const props = defineProps<{ admin: boolean; host: TerminalHost; settings: Record<string, any> }>();
type Line = { item: string; unit: string; quantity: string };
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
});
const sale = ref(blank()),
	book = shallowRef<any>(),
	receipt = ref<any>(),
	busy = ref(false),
	error = ref(""),
	search = ref(""),
	printer = ref(""),
	printers = ref<string[]>([]);
const customerQuery = ref("");
const customerPage = ref(0);
const receiptPage = ref(0);
const pageSize = 50;
const customers = computed(() =>
	book.value.entries.filter((r: any) => r.kind === "Customers" && !r.erpDisabled),
);
const filtered = computed(() => {
	const term = customerQuery.value.trim().toLowerCase();
	return term
		? customers.value.filter((c: any) =>
				[c.name, c.code, c.phone].some((x) => x?.toLowerCase().includes(term)),
			)
		: customers.value;
});
const customerChoices = computed(() => {
	const start = customerPage.value * pageSize;
	const rows = filtered.value.slice(start, start + pageSize);
	const selected = sale.value.customer;
	if (selected && !rows.some((r: any) => r.code === selected)) {
		const current = customers.value.find((c: any) => c.code === selected);
		if (current) rows.unshift(current);
	}
	return rows;
});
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
const promotions = computed(() =>
	(book.value?.entries || []).filter((r: any) => r.kind === "Promotions" && r.active === "Yes"),
);
const activePromotion = computed(() => promotions.value.find((r: any) => r.code === sale.value.promotion));
const loyaltyBalance = computed(() =>
	sale.value.customer ? (book.value?.loyaltyBalances?.[sale.value.customer] ?? 0) : 0,
);
const openQuotes = computed(() =>
	(book.value?.entries || []).filter((r: any) => r.kind === "Quotes" && r.status === "Open"),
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
const panel = ref<"" | "discount" | "tax" | "split" | "promotion" | "loyalty">("");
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
function togglePanel(name: "discount" | "tax" | "split" | "promotion" | "loyalty") {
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
		customerQuery.value = "";
		customerPage.value = receiptPage.value = 0;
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

const customerSelect = ref<HTMLSelectElement>();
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
		customerSelect.value?.focus();
	} else if (event.key === "F6") {
		event.preventDefault();
		holdSale();
	} else if (event.key === "F9") {
		event.preventDefault();
		payNow();
	}
}
onMounted(() => {
	window.addEventListener("keydown", shortcuts);
	void load();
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

					<section v-if="openQuotes.length" class="sa-card">
						<div class="sa-card-head">
							<h3 class="sa-section-title">
								<v-icon icon="mdi-file-document-outline" />Quotes · {{ openQuotes.length }}
							</h3>
						</div>
						<div class="sa-rows">
							<div v-for="q in openQuotes" :key="q.reference" class="sa-row-item">
								<span
									>{{ q.reference }} · {{ q.date }} ·
									{{ q.customer || settings.customer }}</span
								>
								<strong>{{ money(Number(q.total)) }}</strong>
								<span class="sa-btn-row">
									<button
										type="button"
										class="sa-btn sa-btn--soft sa-btn--sm"
										@click="convertQuote(q)"
									>
										Convert to sale
									</button>
									<button
										type="button"
										class="sa-btn sa-btn--ghost sa-btn--sm"
										@click="run(() => quoteStatus(q.reference, 'Expired'))"
									>
										Expire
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
						<input
							v-if="customers.length > pageSize"
							type="search"
							aria-label="Search customers"
							placeholder="Customer name, code or phone"
							v-model="customerQuery"
							:disabled="!!sale.lines.length"
							@input="customerPage = 0"
						/>
						<label class="sa-field"
							>Customer<select
								ref="customerSelect"
								v-model="sale.customer"
								:disabled="!!sale.lines.length"
							>
								<option value="">{{ settings.customer }}</option>
								<option v-for="c in customerChoices" :key="c.code" :value="c.code">
									{{ c.name }} · {{ c.code }}
								</option>
							</select></label
						>
						<div v-if="customers.length > pageSize && !sale.lines.length" class="sa-btn-row">
							<button
								class="sa-btn sa-btn--ghost sa-btn--sm"
								:disabled="!customerPage"
								@click="customerPage--"
							>
								Previous customers
							</button>
							<span class="sa-help"
								>{{ filtered.length }} matches · Selected {{ catalog.customer }}</span
							>
							<button
								class="sa-btn sa-btn--ghost sa-btn--sm"
								:disabled="(customerPage + 1) * pageSize >= filtered.length"
								@click="customerPage++"
							>
								Next customers
							</button>
						</div>
						<p v-if="sale.customer" class="sa-help" style="margin: 6px 0 0">
							Outstanding (udhaar):
							<strong :class="{ 'sa-owing': outstanding > 0 }">{{ money(outstanding) }}</strong>
							<template v-if="selectedCustomer?.creditLimit">
								· Limit {{ money(Number(selectedCustomer.creditLimit)) }}</template
							>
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
	.billing pre {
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
