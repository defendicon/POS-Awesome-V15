<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import LocalDashboard from "./LocalDashboard.vue";
import { expandDisabled, moduleForPage, optionalModules, visibleModules } from "./modules";
import { plainPayload, type AppInfo, type TerminalHost } from "./terminalHost";
import { receiptText } from "../offline/terminal/billing.mjs";

const props = defineProps<{ host: TerminalHost }>();
const emit = defineEmits<{ erp: [] }>();
interface Staff {
	id: string;
	name: string;
	enabled: boolean;
	role: "admin" | "cashier";
}
const blankConfig = () => ({
	company: "",
	warehouse: "Main Store",
	priceList: "Retail",
	currency: "PKR",
	precision: 2,
	customer: "Walk-In",
	cash: "Cash",
	bank: "",
	timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
	allowNegativeStock: false,
	phone: "",
	address: "",
	taxId: "",
	receiptHeader: "",
	receiptFooter: "Thank you for shopping with us",
	returnPolicy: "",
	taxName: "Tax",
	defaultTaxRate: 0,
	invoicePrefix: "S",
	paperWidth: "80",
	autoPrint: false,
	showCustomerOnReceipt: true,
	showCashierOnReceipt: true,
	maxCashierDiscountPercent: 100,
	requireShift: false,
	accent: "#14a091",
	density: "comfortable",
	currencySymbol: "",
	labelSize: "50x30",
	loyaltyEnabled: false,
	loyaltyPointsPer100: 1,
	loyaltyPointValue: 1,
	cashierCanRefund: false,
	receiptDesign: "classic",
	receiptFontSize: "normal",
	showInvoiceBarcode: false,
	receiptLogoText: "",
	disabledModules: [] as string[],
});
const config = ref(blankConfig());
type View = {
	configured: boolean;
	account?: Staff;
	users: Staff[];
	settings?: typeof config.value;
};
const state = ref<View>();
const selected = ref(""),
	name = ref(""),
	pin = ref(""),
	repeat = ref("");
const busy = ref(false),
	error = ref(""),
	notice = ref("");
const page = ref("overview");
const pendingQuote = ref<Record<string, unknown>>();
const settingsTab = ref("Store profile");
const settingsTabs = [
	"Store profile",
	"Tax",
	"Receipt",
	"Billing rules",
	"Payments",
	"Appearance",
	"Modules",
	"Loyalty/Promotions",
	"Backup & data",
];
const navModules = computed(() =>
	visibleModules(account.value?.role || "cashier", state.value?.settings?.disabledModules || []),
);
const pageModule = computed(() => moduleForPage(page.value));
const password = ref(""),
	confirmation = ref("");
const reset = ref<Staff>();
const account = computed(() => state.value?.account);
const admin = computed(() => account.value?.role === "admin");
// Accent + density apply live while editing settings, otherwise the
// saved values style the whole workspace.
const appearance = computed(() =>
	page.value === "settings" && account.value ? config.value : state.value?.settings,
);
const shellStyle = computed(() => {
	const accent = appearance.value?.accent;
	return accent && /^#[0-9a-fA-F]{6}$/.test(accent)
		? { "--sa-primary": accent, "--sa-primary-soft": accent + "22" }
		: {};
});
const receiptPreview = computed(() =>
	receiptText(
		{
			company: config.value.company || "Your store",
			warehouse: config.value.warehouse,
			kind: "Sale",
			reference: (config.value.invoicePrefix || "S") + "-101",
			date: new Intl.DateTimeFormat("sv-SE").format(new Date()),
			cashier: account.value?.name || "Cashier",
			customer: config.value.customer,
			list: config.value.priceList,
			currency: config.value.currency,
			precision: config.value.precision,
			lines: [
				{ item: "001", name: "Sample item", quantity: 2, unit: "Each", rate: "250", amount: 500 },
			],
			gross: 500,
			discount: 0,
			tax: (500 * (Number(config.value.defaultTaxRate) || 0)) / 100,
			taxRate: Number(config.value.defaultTaxRate) || 0,
			total: 500 + (500 * (Number(config.value.defaultTaxRate) || 0)) / 100,
			cashMethod: config.value.cash || "Cash",
			bankMethod: config.value.bank,
			cash: 500 + (500 * (Number(config.value.defaultTaxRate) || 0)) / 100,
			bank: 0,
			due: 500,
			change: 0,
		},
		config.value,
	),
);
const dashboardEntries = ref<Record<string, unknown>[]>();
async function loadDashboard() {
	try {
		const result = await props.host.standalone!({ op: "records" });
		if (result.value) dashboardEntries.value = (result.value as { entries: [] }).entries;
	} catch {
		dashboardEntries.value = [];
	}
}
const appInfo = ref<AppInfo>();
async function loadAppInfo() {
	try {
		appInfo.value = await props.host.appInfo?.();
	} catch {
		appInfo.value = undefined;
	}
}
async function openDataFolder() {
	error.value = notice.value = "";
	try {
		await props.host.openDataFolder?.();
	} catch {
		error.value = "Could not open the data folder.";
	}
}
function convertQuote(quoteRow: Record<string, unknown>) {
	pendingQuote.value = quoteRow;
	navigate("billing");
}
function navigate(next: string) {
	const target = moduleForPage(next);
	const disabled = expandDisabled(state.value?.settings?.disabledModules || []);
	if (target?.optional && disabled.includes(target.id)) next = "overview";
	page.value = next;
	if (next === "overview" && account.value?.role === "admin") void loadDashboard();
	if (next === "settings") void loadAppInfo();
	if (state.value?.settings) config.value = { ...blankConfig(), ...state.value.settings };
	password.value = confirmation.value = "";
	reset.value = undefined;
	pin.value = repeat.value = name.value = notice.value = error.value = "";
}
async function send(op: string, fields: Record<string, unknown> = {}): Promise<void> {
	if (busy.value) return;
	error.value = notice.value = "";
	if (["setup", "add", "reset"].includes(op) && pin.value !== repeat.value) {
		error.value = "PINs do not match.";
		return;
	}
	busy.value = true;
	try {
		if (op === "lock") state.value = undefined;
		// Plain-clone: nested reactive values (e.g. settings.disabledModules)
		// must not reach the host bridge as Vue proxies.
		const result = await props.host.standalone!(plainPayload({ op, ...fields }));
		if (result.error || !result.value) throw Error(result.error || "No local response.");
		if ((result.value as { cancelled?: boolean }).cancelled) {
			notice.value = "Cancelled.";
			return;
		}
		if (op === "importPortable") {
			busy.value = false;
			await send("status");
			notice.value = "Restored. Unlock with your original staff PIN.";
			return;
		}
		if (op === "backup" || op === "exportPortable") {
			const copy = result.value as { path: string; bytes: number };
			notice.value = "Verified backup (" + copy.bytes + " bytes) · " + copy.path;
			return;
		}
		if (op === "lock") {
			navigate("overview");
			busy.value = false;
			return await send("status");
		}
		state.value = result.value as View;
		selected.value = state.value.users[0]?.id || "";
		navigate(["add", "enable", "reset"].includes(op) ? "staff" : "overview");
		if (["settings", "add", "enable", "reset"].includes(op)) notice.value = "Saved on this device.";
	} catch (e) {
		error.value = e instanceof Error ? e.message : "Could not open local storage.";
	} finally {
		busy.value = false;
		password.value = confirmation.value = "";
		pin.value = repeat.value = "";
	}
}
const hasItems = computed(() => (dashboardEntries.value || []).some((r: any) => r.kind === "Items"));
async function addSampleData() {
	if (
		!window.confirm(
			"Add sample data? This adds a demo general store: 24 items, 8 customers, 5 suppliers, purchases, two weeks of sales (including udhaar), expenses, payments, cheques, quotes and orders. Everything is marked DEMO- and your existing records are kept untouched.",
		)
	)
		return;
	busy.value = true;
	error.value = notice.value = "";
	try {
		const result = await props.host.standalone!({ op: "sampleData" });
		if (result.error || !result.value) throw Error(result.error || "Sample data failed.");
		const value = result.value as { counts?: Record<string, number>; total?: number };
		const counts = value.counts || {};
		notice.value =
			"Sample data added: " +
			(counts.Items || 0) +
			" items, " +
			(counts.Customers || 0) +
			" customers, " +
			(counts.Suppliers || 0) +
			" suppliers, " +
			(counts.Sale || 0) +
			" sales, " +
			(counts.Expenses || 0) +
			" expenses (" +
			(value.total || 0) +
			" records). Open Billing or Overview to explore.";
		await loadDashboard();
	} catch (e) {
		error.value = e instanceof Error ? e.message : "Sample data failed.";
	} finally {
		busy.value = false;
	}
}

const eraseName = ref("");
const erasePin = ref("");
async function eraseStore() {
	if (
		!window.confirm(
			"Erase this store and start fresh? ALL local data (items, customers, sales, khata, settings, staff PINs) will be permanently deleted from this PC. Download a portable backup first if you may need it again.",
		)
	)
		return;
	busy.value = true;
	error.value = notice.value = "";
	try {
		const result = await props.host.standalone!({
			op: "eraseStore",
			companyName: eraseName.value,
			pin: erasePin.value,
		});
		if (result.error || !result.value) throw Error(result.error || "Erase failed.");
		eraseName.value = erasePin.value = "";
		dashboardEntries.value = [];
		state.value = undefined;
		busy.value = false;
		await send("status");
		notice.value = "Store erased. Set up a fresh store to continue.";
	} catch (e) {
		error.value = e instanceof Error ? e.message : "Erase failed.";
	} finally {
		busy.value = false;
		erasePin.value = "";
	}
}

// Ctrl+K global search palette: items, customers, receipts, pages.
const paletteOpen = ref(false);
const paletteQuery = ref("");
const paletteIndex = ref(0);
const paletteResults = computed(() => {
	const term = paletteQuery.value.trim().toLowerCase();
	const entries = dashboardEntries.value || [];
	const rows: { label: string; hint: string; page: string }[] = [];
	for (const mod of navModules.value) rows.push({ label: mod.label, hint: "Page", page: mod.page });
	for (const r of entries as any[]) {
		if (rows.length > 40) break;
		if (r.kind === "Items")
			rows.push({ label: `${r.name} · ${r.code}`, hint: "Item · open Billing", page: "billing" });
		else if (r.kind === "Customers")
			rows.push({ label: `${r.name} · ${r.code}`, hint: "Customer · open Billing", page: "billing" });
		else if (r.kind === "Sale" || r.kind === "Return")
			rows.push({
				label: `${r.reference} · ${r.customer}`,
				hint: "Receipt · open Billing",
				page: "billing",
			});
	}
	return rows.filter((r) => !term || (r.label + " " + r.hint).toLowerCase().includes(term)).slice(0, 12);
});
async function openPalette() {
	paletteOpen.value = true;
	paletteQuery.value = "";
	paletteIndex.value = 0;
	if (admin.value) await loadDashboard();
}
function paletteKey(event: KeyboardEvent) {
	if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
		event.preventDefault();
		if (account.value) void openPalette();
		return;
	}
	if (!paletteOpen.value) return;
	if (event.key === "Escape") paletteOpen.value = false;
	else if (event.key === "ArrowDown") {
		event.preventDefault();
		paletteIndex.value = Math.min(paletteResults.value.length - 1, paletteIndex.value + 1);
	} else if (event.key === "ArrowUp") {
		event.preventDefault();
		paletteIndex.value = Math.max(0, paletteIndex.value - 1);
	} else if (event.key === "Enter") {
		const row = paletteResults.value[paletteIndex.value];
		if (row) {
			paletteOpen.value = false;
			navigate(row.page);
		}
	}
}
onMounted(() => {
	window.addEventListener("keydown", paletteKey);
	void send("status");
});
onBeforeUnmount(() => window.removeEventListener("keydown", paletteKey));
</script>
<template>
	<div
		class="sa sa-shell"
		:class="{ 'sa-density-compact': appearance?.density === 'compact' }"
		:style="shellStyle"
	>
		<!-- Signed-in workspace: sidebar app shell -->
		<div v-if="account && state" class="sa-layout">
			<aside class="sa-sidebar">
				<div class="sa-brand">
					<span class="sa-logo"><v-icon icon="mdi-point-of-sale" /></span>
					<span>
						POS Awesome
						<small>Standalone store</small>
					</span>
				</div>
				<nav class="sa-nav" aria-label="Standalone">
					<button
						v-for="mod in navModules"
						:key="mod.id"
						class="sa-nav-btn"
						:class="{ active: page === mod.page }"
						:aria-current="page === mod.page ? 'page' : undefined"
						@click="navigate(mod.page)"
					>
						<v-icon :icon="mod.icon" />{{ mod.label }}
					</button>
				</nav>
				<div class="sa-side-foot">
					<div class="sa-user">
						<span class="sa-avatar">{{ account.name.charAt(0) }}</span>
						<span>
							<strong>{{ account.name }}</strong>
							<small>{{ account.role }}</small>
						</span>
					</div>
				</div>
			</aside>

			<main class="sa-main">
				<header class="sa-topbar">
					<div>
						<div class="sa-eyebrow">{{ account.name }} · {{ account.role }}</div>
						<h1 class="sa-title">{{ state?.settings?.company }}</h1>
					</div>
					<div class="sa-top-actions">
						<span class="sa-chip sa-chip--offline">
							<v-icon icon="mdi-wifi-off" />Offline · saved on this device
						</span>
						<button class="sa-btn sa-btn--ghost" :disabled="busy" @click="send('lock')">
							<v-icon icon="mdi-lock-outline" />Lock workspace
						</button>
					</div>
				</header>

				<p v-if="error" class="sa-alert" role="alert">
					<v-icon icon="mdi-alert-circle-outline" />{{ error }}
				</p>
				<p v-if="notice" class="sa-notice" role="status">
					<v-icon icon="mdi-check-circle-outline" />{{ notice }}
				</p>

				<fieldset :disabled="busy">
					<details v-if="admin && page === 'overview'" class="sa-details">
						<summary><v-icon icon="mdi-shield-key-outline" />Create portable backup</summary>
						<div class="sa-details-body">
							<p class="sa-help">
								Save the file outside this PC before reinstalling Windows. Keep the password
								separately. It cannot be reset.
							</p>
							<form class="sa-form" @submit.prevent="send('exportPortable', { password })">
								<div class="sa-grid">
									<label class="sa-field"
										>Recovery password<input
											v-model="password"
											type="password"
											autocomplete="off"
											required
											minlength="12"
											maxlength="256"
									/></label>
									<label class="sa-field"
										>Repeat recovery password<input
											v-model="confirmation"
											type="password"
											autocomplete="off"
											required
											maxlength="256"
									/></label>
								</div>
								<div class="sa-btn-row">
									<button class="sa-btn" :disabled="password !== confirmation">
										<v-icon icon="mdi-folder-outline" />Choose backup folder
									</button>
								</div>
							</form>
						</div>
					</details>

					<form
						v-if="admin && page === 'settings'"
						class="sa-settings-layout"
						@submit.prevent="send('settings', { settings: { ...config }, name, pin })"
						style="margin-top: 20px"
					>
						<nav class="sa-settings-nav" aria-label="Settings sections">
							<button
								v-for="tab in settingsTabs"
								:key="tab"
								type="button"
								class="sa-settings-tab"
								:class="{ active: settingsTab === tab }"
								@click="settingsTab = tab"
							>
								{{ tab }}
							</button>
						</nav>
						<div class="sa-form">
							<section v-if="settingsTab === 'Store profile'" class="sa-card sa-form">
								<div class="sa-card-head">
									<h2 class="sa-section-title">
										<v-icon icon="mdi-storefront-outline" />Store profile
									</h2>
									<span class="sa-chip">Saved on this device</span>
								</div>
								<div class="sa-grid">
									<label class="sa-field"
										>Company name<input
											v-model.trim="config.company"
											required
											maxlength="80"
											placeholder="Your business"
									/></label>
									<label class="sa-field"
										>Phone<input
											v-model.trim="config.phone"
											maxlength="40"
											placeholder="0300 1234567"
									/></label>
									<label class="sa-field"
										>Tax ID (NTN)<input v-model.trim="config.taxId" maxlength="40"
									/></label>
									<label class="sa-field"
										>Warehouse<input
											v-model.trim="config.warehouse"
											required
											maxlength="80"
									/></label>
								</div>
								<label class="sa-field"
									>Address<textarea
										v-model.trim="config.address"
										rows="2"
										maxlength="200"
										placeholder="Shop address printed on receipts"
									></textarea>
								</label>
							</section>

							<section v-if="settingsTab === 'Receipt'" class="sa-card sa-form">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-receipt-text-outline" />Receipt
								</h2>
								<div class="sa-grid">
									<label class="sa-field"
										>Invoice prefix<input
											v-model.trim="config.invoicePrefix"
											maxlength="6"
											pattern="[A-Za-z0-9]{1,6}"
											placeholder="S"
									/></label>
									<label class="sa-field"
										>Paper width<select v-model="config.paperWidth">
											<option value="80">80 mm</option>
											<option value="58">58 mm</option>
										</select></label
									>
								</div>
								<div class="sa-field">
									Receipt design
									<div
										class="sa-design-picker"
										role="radiogroup"
										aria-label="Receipt design"
									>
										<button
											v-for="design in [
												'classic',
												'modern',
												'compact',
												'detailed',
												'minimal',
											]"
											:key="design"
											type="button"
											class="sa-design-card"
											:class="{ active: config.receiptDesign === design }"
											@click="config.receiptDesign = design"
										>
											<strong>{{ design }}</strong>
											<small>{{
												design === "classic"
													? "Traditional two-line items"
													: design === "modern"
														? "Centered header, boxed total"
														: design === "compact"
															? "Single-line items, less paper"
															: design === "detailed"
																? "Codes, rates and full split"
																: "Name, items and total only"
											}}</small>
										</button>
									</div>
								</div>
								<div class="sa-grid">
									<label class="sa-field"
										>Receipt font size<select v-model="config.receiptFontSize">
											<option value="small">Small</option>
											<option value="normal">Normal</option>
											<option value="large">Large</option>
										</select></label
									>
									<label class="sa-field"
										>Logo text (optional)<input
											v-model.trim="config.receiptLogoText"
											maxlength="24"
											placeholder="e.g. AN"
									/></label>
									<label class="sa-check sa-check--plain">
										<input v-model="config.showInvoiceBarcode" type="checkbox" /> Print
										invoice barcode on receipt
									</label>
								</div>
								<label class="sa-field"
									>Receipt header<textarea
										v-model.trim="config.receiptHeader"
										rows="2"
										maxlength="240"
										placeholder="Printed under the company name"
									></textarea>
								</label>
								<label class="sa-field"
									>Receipt footer<textarea
										v-model.trim="config.receiptFooter"
										rows="2"
										maxlength="240"
									></textarea>
								</label>
								<label class="sa-field"
									>Return policy<textarea
										v-model.trim="config.returnPolicy"
										rows="2"
										maxlength="300"
										placeholder="e.g. Returns within 7 days with receipt"
									></textarea>
								</label>
								<div class="sa-grid">
									<label class="sa-check sa-check--plain">
										<input v-model="config.autoPrint" type="checkbox" /> Auto-print
										receipt after sale
									</label>
									<label class="sa-check sa-check--plain">
										<input v-model="config.showCustomerOnReceipt" type="checkbox" /> Show
										customer on receipt
									</label>
									<label class="sa-check sa-check--plain">
										<input v-model="config.showCashierOnReceipt" type="checkbox" /> Show
										cashier on receipt
									</label>
								</div>
							</section>

							<section
								v-if="['Tax', 'Billing rules'].includes(settingsTab)"
								class="sa-card sa-form"
							>
								<h2 class="sa-section-title">
									<v-icon icon="mdi-percent-outline" />Tax &amp; billing rules
								</h2>
								<div v-if="settingsTab === 'Tax'" class="sa-grid">
									<label class="sa-field"
										>Tax name<input
											v-model.trim="config.taxName"
											maxlength="30"
											placeholder="Tax / GST / VAT"
									/></label>
									<label class="sa-field"
										>Default tax rate %<input
											v-model.number="config.defaultTaxRate"
											type="number"
											min="0"
											max="100"
											step="0.01"
									/></label>
								</div>
								<div v-if="settingsTab === 'Billing rules'" class="sa-grid">
									<label class="sa-field"
										>Max cashier discount %<input
											v-model.number="config.maxCashierDiscountPercent"
											type="number"
											min="0"
											max="100"
											step="0.5"
									/></label>
								</div>
								<p class="sa-help">
									Default tax applies to every new sale automatically. Cashiers cannot
									discount beyond the limit; administrators are unlimited.
								</p>
								<div v-if="settingsTab === 'Billing rules'" class="sa-grid">
									<label class="sa-check sa-check--plain">
										<input v-model="config.requireShift" type="checkbox" /> Require open
										shift to bill
									</label>
									<label class="sa-check sa-check--plain">
										<input v-model="config.allowNegativeStock" type="checkbox" /> Allow
										negative stock
									</label>
									<label class="sa-check sa-check--plain">
										<input v-model="config.cashierCanRefund" type="checkbox" /> Cashiers
										can process refunds
									</label>
								</div>
							</section>

							<section v-if="settingsTab === 'Payments'" class="sa-card sa-form">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-wallet-outline" />Payments &amp; defaults
								</h2>
								<div class="sa-grid">
									<label class="sa-field"
										>Currency code<input
											v-model.trim="config.currency"
											required
											pattern="[A-Za-z]{3}"
											maxlength="3"
									/></label>
									<label class="sa-field"
										>Currency symbol<input
											v-model.trim="config.currencySymbol"
											maxlength="6"
											placeholder="Rs (optional)"
									/></label>
									<label class="sa-field"
										>Decimal places<input
											v-model.number="config.precision"
											required
											type="number"
											min="0"
											max="4"
									/></label>
									<label class="sa-field"
										>Price list<input
											v-model.trim="config.priceList"
											required
											maxlength="80"
									/></label>
									<label class="sa-field"
										>Default customer<input
											v-model.trim="config.customer"
											required
											maxlength="80"
									/></label>
									<label class="sa-field"
										>Cash method<input v-model.trim="config.cash" required maxlength="80"
									/></label>
									<label class="sa-field"
										>Bank method (optional)<input
											v-model.trim="config.bank"
											maxlength="80"
											placeholder="Online transfer"
									/></label>
									<label class="sa-field"
										>Time zone<input
											v-model.trim="config.timezone"
											required
											maxlength="80"
									/></label>
								</div>
							</section>

							<section v-if="settingsTab === 'Loyalty/Promotions'" class="sa-card sa-form">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-star-outline" />Loyalty, promotions &amp; labels
								</h2>
								<div class="sa-grid">
									<label class="sa-check sa-check--plain">
										<input v-model="config.loyaltyEnabled" type="checkbox" /> Enable
										loyalty points
									</label>
									<label class="sa-field"
										>Points per 100 spent<input
											v-model.number="config.loyaltyPointsPer100"
											type="number"
											min="0"
											max="1000"
											step="0.5"
									/></label>
									<label class="sa-field"
										>Value of 1 point<input
											v-model.number="config.loyaltyPointValue"
											type="number"
											min="0"
											max="1000"
											step="0.5"
									/></label>
									<label class="sa-field"
										>Default label size<select v-model="config.labelSize">
											<option value="38x25">38 × 25 mm</option>
											<option value="50x30">50 × 30 mm</option>
											<option value="A4">A4 sheet grid</option>
										</select></label
									>
								</div>
								<p class="sa-help">
									Promotions are managed in Accounting → Registers → Promotions and replace
									the manual discount. Barcode labels print from Inventory → Labels.
								</p>
							</section>

							<section v-if="settingsTab === 'Appearance'" class="sa-card sa-form">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-palette-outline" />Appearance
								</h2>
								<div class="sa-grid">
									<label class="sa-field"
										>Accent colour<span class="sa-accent-row"
											><input
												v-model="config.accent"
												type="color"
												aria-label="Accent colour" /><input
												v-model.trim="config.accent"
												maxlength="7"
												pattern="#[0-9a-fA-F]{6}" /></span
									></label>
									<label class="sa-field"
										>Density<select v-model="config.density">
											<option value="comfortable">Comfortable</option>
											<option value="compact">Compact</option>
										</select></label
									>
								</div>
								<div class="sa-btn-row">
									<button
										type="button"
										class="sa-btn sa-btn--ghost sa-btn--sm"
										v-for="c in [
											'#14a091',
											'#2563eb',
											'#7c3aed',
											'#db2777',
											'#ea580c',
											'#0f766e',
										]"
										:key="c"
										@click="config.accent = c"
									>
										<span class="sa-swatch" :style="{ background: c }"></span>{{ c }}
									</button>
								</div>
							</section>

							<section v-if="settingsTab === 'Modules'" class="sa-card sa-form">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-view-module-outline" />Modules
								</h2>
								<p class="sa-help">
									Switch optional modules on or off for this store. Billing, overview and
									settings always stay on. Save settings to apply.
								</p>
								<div class="sa-grid">
									<label
										v-for="mod in optionalModules"
										:key="mod.id"
										class="sa-check sa-check--plain"
									>
										<input
											type="checkbox"
											:checked="!config.disabledModules.includes(mod.id)"
											@change="
												config.disabledModules = ($event.target as HTMLInputElement)
													.checked
													? config.disabledModules.filter((id) => id !== mod.id)
													: [...config.disabledModules, mod.id]
											"
										/>
										{{ mod.label }}
									</label>
								</div>
							</section>

							<section v-if="settingsTab === 'Backup & data'" class="sa-card sa-form">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-backup-restore" />Backup &amp; data
								</h2>
								<p class="sa-help">
									Encrypted copy on this PC. Keep this Windows profile for recovery.
									Portable backup for moving PCs is on the overview page.
								</p>
								<div class="sa-app-info">
									<p class="sa-app-info-title">
										POS Offline Pilot · Standalone · Version
										{{ appInfo?.version || "—" }}
									</p>
									<p class="sa-help">
										Data folder — your store data lives here, separate from the app
										folder, so it survives uninstalling or deleting the app. A new build
										with the same folder shows the old profile. Before replacing builds,
										exit the old app from the Windows tray (Exit POS) or the old window
										may come forward instead.
									</p>
									<code class="sa-data-path">{{
										appInfo?.dataFolder || "Loading data folder…"
									}}</code>
									<div class="sa-btn-row">
										<button
											type="button"
											class="sa-btn sa-btn--ghost"
											:disabled="!appInfo"
											@click="openDataFolder"
										>
											<v-icon icon="mdi-folder-open-outline" />Open data folder
										</button>
									</div>
								</div>
								<div class="sa-btn-row">
									<button
										type="button"
										class="sa-btn sa-btn--ghost"
										@click="send('backup')"
									>
										<v-icon icon="mdi-backup-restore" />Back up standalone data
									</button>
									<button type="button" class="sa-btn sa-btn--ghost" @click="addSampleData">
										<v-icon icon="mdi-database-plus-outline" />Load demo data
									</button>
								</div>
								<p class="sa-help">
									Load demo data adds a sample general store (items, customers, suppliers,
									purchases, sales history, expenses, khata, cheques) marked DEMO- for
									testing. Your own records are not changed.
								</p>
								<div class="sa-danger-zone">
									<h3>Erase store and start fresh</h3>
									<p class="sa-help">
										Uninstalling the app does not delete store data, so a reinstall shows
										the old profile. Erase here for a clean slate: every local record,
										setting and staff PIN is permanently deleted. First create a portable
										backup on the overview page if you may need this data again.
									</p>
									<label class="sa-field">
										Type company name to confirm
										<input
											v-model="eraseName"
											:placeholder="state?.settings?.company || 'Company name'"
											autocomplete="off"
										/>
									</label>
									<label class="sa-field">
										Admin PIN
										<input
											v-model="erasePin"
											type="password"
											inputmode="numeric"
											autocomplete="off"
										/>
									</label>
									<button
										type="button"
										class="sa-btn sa-btn--danger"
										:disabled="
											busy ||
											eraseName.trim() !== (state?.settings?.company || '') ||
											erasePin.length < 6
										"
										@click="eraseStore"
									>
										<v-icon icon="mdi-delete-forever-outline" />Erase store and start
										fresh
									</button>
								</div>
							</section>

							<div class="sa-btn-row sa-btn-row--end">
								<button class="sa-btn">
									<v-icon icon="mdi-content-save-outline" />Save settings
								</button>
							</div>
						</div>
						<aside v-if="settingsTab === 'Receipt'" class="sa-settings-preview">
							<div class="sa-card">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-eye-outline" />Receipt preview
								</h2>
								<div class="sa-slip">
									<pre
										class="sa-receipt sa-receipt--preview"
										:class="{
											'sa-receipt--58': config.paperWidth === '58',
											'sa-receipt--small': config.receiptFontSize === 'small',
											'sa-receipt--large': config.receiptFontSize === 'large',
										}"
										>{{ receiptPreview }}</pre
									>
								</div>
								<p class="sa-help">
									Updates live as you edit. Save settings to apply everywhere.
								</p>
							</div>
						</aside>
					</form>

					<template v-else-if="admin && page === 'staff'">
						<section class="sa-card" style="margin-top: 20px">
							<div class="sa-card-head">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-account-multiple-outline" />Staff
								</h2>
								<span class="sa-chip">{{ state.users.length }} people</span>
							</div>
							<div class="sa-rows">
								<div class="sa-row-item" v-for="u in state.users" :key="u.id">
									<div class="sa-user">
										<span class="sa-avatar">{{ u.name.charAt(0) }}</span>
										<span>
											<strong>{{ u.name }}</strong>
											<small>{{ u.role }}{{ u.enabled ? "" : " · Disabled" }}</small>
										</span>
									</div>
									<div class="sa-btn-row">
										<button
											class="sa-btn sa-btn--ghost sa-btn--sm"
											@click="
												navigate('staff');
												reset = u;
											"
										>
											Change PIN
										</button>
										<button
											v-if="u.role === 'cashier'"
											class="sa-btn sa-btn--ghost sa-btn--sm"
											@click="send('enable', { id: u.id, enabled: !u.enabled })"
										>
											{{ u.enabled ? "Disable" : "Enable" }}
										</button>
									</div>
								</div>
							</div>
						</section>
						<form
							class="sa-card sa-form"
							style="margin-top: 20px"
							@submit.prevent="send(reset ? 'reset' : 'add', { id: reset?.id, name, pin })"
						>
							<h2 class="sa-section-title">
								<v-icon icon="mdi-account-plus-outline" />{{
									reset ? "Change PIN for " + reset.name : "New cashier"
								}}
							</h2>
							<label v-if="!reset" class="sa-field"
								>Cashier name<input v-model.trim="name" maxlength="80" required
							/></label>
							<div class="sa-grid">
								<label class="sa-field"
									>New PIN (6–12 digits)<input
										class="sa-pin"
										type="password"
										v-model="pin"
										inputmode="numeric"
										required
										pattern="[0-9]{6,12}"
										maxlength="12"
										autocomplete="new-password"
								/></label>
								<label class="sa-field"
									>Confirm PIN<input
										class="sa-pin"
										type="password"
										v-model="repeat"
										inputmode="numeric"
										required
										maxlength="12"
										autocomplete="new-password"
								/></label>
							</div>
							<div class="sa-btn-row">
								<button class="sa-btn">{{ reset ? "Save PIN" : "Add cashier" }}</button>
								<button
									v-if="reset"
									type="button"
									class="sa-btn sa-btn--ghost"
									@click="navigate('staff')"
								>
									Cancel
								</button>
							</div>
						</form>
					</template>

					<div
						v-else-if="
							pageModule?.component && state.settings && pageModule.roles.includes(account.role)
						"
						style="margin-top: 20px"
					>
						<component
							:key="page"
							:is="pageModule.component"
							:admin="admin"
							:host="host"
							:settings="state.settings"
							:users="state.users"
							:title="pageModule.label"
							:icon="pageModule.icon"
							:kinds="pageModule.registerKinds"
							:quote-load="pendingQuote"
							@convert-quote="convertQuote"
							@quote-loaded="pendingQuote = undefined"
						/>
					</div>

					<template v-else-if="state.settings">
						<LocalDashboard
							v-if="admin && dashboardEntries"
							:entries="dashboardEntries"
							:settings="state.settings"
							style="margin-top: 20px"
							@navigate="navigate"
						/>
						<div v-if="!admin" class="sa-stats" style="margin-top: 20px">
							<div
								class="sa-stat"
								v-for="(value, key) in {
									Warehouse: config.warehouse,
									Currency: config.currency,
									'Price list': config.priceList,
									Payments: [config.cash, config.bank].filter(Boolean).join(' · '),
								}"
								:key="key"
							>
								<small>{{ key }}</small>
								<strong>{{ value }}</strong>
							</div>
						</div>
						<section v-if="!admin" class="sa-card" style="margin-top: 20px">
							<div class="sa-card-head">
								<div>
									<h2 class="sa-section-title">
										<v-icon icon="mdi-cash-register" />Ready to sell
									</h2>
									<p class="sa-help" role="status" style="margin-top: 6px">
										Open Billing to start a local sale.
									</p>
								</div>
								<button class="sa-btn sa-btn--lg" @click="navigate('billing')">
									Start billing<v-icon icon="mdi-arrow-right" />
								</button>
							</div>
						</section>
						<section
							v-if="admin && dashboardEntries && !hasItems"
							class="sa-card"
							style="margin-top: 20px"
						>
							<div class="sa-btn-row sa-btn-row--between">
								<p class="sa-help">
									No items yet. Add sample data to try billing, or add your own items in
									Inventory.
								</p>
								<button class="sa-btn" @click="addSampleData">
									<v-icon icon="mdi-database-plus-outline" />Add sample data
								</button>
							</div>
						</section>
						<section v-if="admin" class="sa-card" style="margin-top: 20px">
							<div class="sa-btn-row sa-btn-row--between">
								<p class="sa-help">
									Encrypted copy on this PC. Keep this Windows profile for recovery.
								</p>
								<button class="sa-btn sa-btn--ghost" @click="send('backup')">
									<v-icon icon="mdi-backup-restore" />Back up standalone data
								</button>
							</div>
						</section>
					</template>
				</fieldset>
			</main>
		</div>

		<div v-if="paletteOpen" class="sa-palette-backdrop" @click.self="paletteOpen = false">
			<div class="sa-palette" role="dialog" aria-label="Search">
				<input
					v-model="paletteQuery"
					type="search"
					placeholder="Search items, customers, receipts, pages…"
					aria-label="Search"
					autofocus
					@input="paletteIndex = 0"
				/>
				<div class="sa-palette-rows">
					<button
						v-for="(row, i) in paletteResults"
						:key="row.label + row.hint"
						type="button"
						class="sa-palette-row"
						:class="{ active: i === paletteIndex }"
						@click="
							paletteOpen = false;
							navigate(row.page);
						"
					>
						<span>{{ row.label }}</span
						><small>{{ row.hint }}</small>
					</button>
					<p v-if="!paletteResults.length" class="sa-help">No matches.</p>
				</div>
				<p class="sa-help">↑↓ navigate · Enter open · Esc close · Ctrl+K search</p>
			</div>
		</div>

		<!-- Signed-out: setup / unlock. Explicit condition (not v-else):
		     the palette overlay above would otherwise capture the else
		     and render login below the signed-in shell on scroll. -->
		<div v-if="!account || !state" class="sa-auth-wrap">
			<div class="sa-auth" :class="{ 'sa-auth--wide': state && !state.configured }">
				<header class="sa-auth-head">
					<span class="sa-logo"><v-icon icon="mdi-point-of-sale" /></span>
					<div class="sa-eyebrow">Local workspace</div>
					<h1 class="sa-title">
						{{ state?.configured ? "Unlock standalone POS" : "Set up your store" }}
					</h1>
					<p class="sa-subtitle">
						Company data stays on this device. Switching workspaces does not import or upload
						records.
					</p>
				</header>

				<p v-if="error" class="sa-alert" role="alert">
					<v-icon icon="mdi-alert-circle-outline" />{{ error }}
				</p>
				<p v-if="notice" class="sa-notice" role="status">
					<v-icon icon="mdi-check-circle-outline" />{{ notice }}
				</p>

				<fieldset :disabled="busy">
					<div v-if="!state" class="sa-card">
						<p v-if="busy" class="sa-loading" role="status">
							<span class="sa-spinner" />Checking workspace…
						</p>
						<button v-else class="sa-btn sa-btn--block" @click="send('lock')">Retry</button>
					</div>

					<form
						v-else-if="state.configured"
						class="sa-card sa-form"
						@submit.prevent="send('unlock', { id: selected, pin })"
					>
						<label class="sa-field"
							>Local user<select v-model="selected" required>
								<option v-for="u in state.users" :key="u.id" :value="u.id">
									{{ u.name }} · {{ u.role }}
								</option>
							</select></label
						>
						<label class="sa-field"
							>Local PIN<input
								class="sa-pin"
								v-model="pin"
								type="password"
								inputmode="numeric"
								pattern="[0-9]{6,12}"
								required
								maxlength="12"
								autocomplete="off"
								placeholder="••••••"
						/></label>
						<button class="sa-btn sa-btn--block sa-btn--lg">
							<v-icon icon="mdi-lock-open-variant" />Unlock workspace
						</button>
					</form>

					<form
						v-else
						class="sa-card sa-form"
						@submit.prevent="send('setup', { settings: { ...config }, name, pin })"
					>
						<h2 class="sa-section-title">
							<v-icon icon="mdi-storefront-outline" />Store settings
						</h2>
						<div class="sa-grid">
							<label class="sa-field"
								>Company name<input
									v-model.trim="config.company"
									required
									maxlength="80"
									placeholder="Your business"
							/></label>
							<label class="sa-field"
								>Warehouse<input v-model.trim="config.warehouse" required maxlength="80"
							/></label>
							<label class="sa-field"
								>Currency code<input
									v-model.trim="config.currency"
									required
									pattern="[A-Za-z]{3}"
									maxlength="3"
							/></label>
							<label class="sa-field"
								>Decimal places<input
									v-model.number="config.precision"
									required
									type="number"
									min="0"
									max="4"
							/></label>
							<label class="sa-field"
								>Price list<input v-model.trim="config.priceList" required maxlength="80"
							/></label>
							<label class="sa-field"
								>Default customer<input
									v-model.trim="config.customer"
									required
									maxlength="80"
							/></label>
							<label class="sa-field"
								>Cash method<input v-model.trim="config.cash" required maxlength="80"
							/></label>
							<label class="sa-field"
								>Bank method (optional)<input
									v-model.trim="config.bank"
									maxlength="80"
									placeholder="Online transfer"
							/></label>
							<label class="sa-field"
								>Time zone<input v-model.trim="config.timezone" required maxlength="80"
							/></label>
						</div>
						<label class="sa-check sa-check--plain">
							<input v-model="config.allowNegativeStock" type="checkbox" />
							Allow negative stock
						</label>
						<hr class="sa-divider" />
						<h2 class="sa-section-title">
							<v-icon icon="mdi-shield-account-outline" />Administrator
						</h2>
						<label class="sa-field"
							>Admin name<input v-model.trim="name" required maxlength="80"
						/></label>
						<div class="sa-grid">
							<label class="sa-field"
								>Admin PIN (6–12 digits)<input
									class="sa-pin"
									type="password"
									v-model="pin"
									inputmode="numeric"
									required
									pattern="[0-9]{6,12}"
									maxlength="12"
									autocomplete="new-password"
							/></label>
							<label class="sa-field"
								>Confirm PIN<input
									class="sa-pin"
									type="password"
									v-model="repeat"
									inputmode="numeric"
									required
									maxlength="12"
									autocomplete="new-password"
							/></label>
						</div>
						<p class="sa-help">Keep your admin PIN safe. There is no online reset.</p>
						<button class="sa-btn sa-btn--block sa-btn--lg">Create local company</button>
					</form>

					<details v-if="state && !state.configured" class="sa-details" style="margin-top: 18px">
						<summary><v-icon icon="mdi-backup-restore" />Restore portable backup</summary>
						<div class="sa-details-body">
							<p class="sa-help">
								Choose a .posabackup file created before the move. Local .backup files require
								the original Windows profile.
							</p>
							<form class="sa-form" @submit.prevent="send('importPortable', { password })">
								<label class="sa-field"
									>Recovery password<input
										v-model="password"
										type="password"
										autocomplete="off"
										required
										minlength="12"
										maxlength="256"
								/></label>
								<div class="sa-btn-row">
									<button class="sa-btn">
										<v-icon icon="mdi-folder-outline" />Choose backup file
									</button>
								</div>
							</form>
						</div>
					</details>
				</fieldset>

				<button class="sa-btn sa-btn--ghost sa-btn--block" :disabled="busy" @click="emit('erp')">
					<v-icon icon="mdi-swap-horizontal" />Switch to ERPNext
				</button>
			</div>
		</div>
	</div>
</template>
<style src="./standalone.css"></style>
