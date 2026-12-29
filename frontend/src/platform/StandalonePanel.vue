<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import LocalDashboard from "./LocalDashboard.vue";
import DigitalQueue from "./DigitalQueue.vue";
import { expandDisabled, moduleForPage, optionalModules, standaloneModules, visibleModules } from "./modules";
import { plainPayload, type AppInfo, type TerminalHost } from "./terminalHost";
import { receiptText } from "../offline/terminal/billing.mjs";
import { exportSheets, xlsxBytes } from "../offline/terminal/exportBook.mjs";
import { accessibleModules, permissionModules } from "../offline/terminal/permissions.mjs";

const props = defineProps<{ host: TerminalHost }>();
const emit = defineEmits<{ erp: [] }>();
interface Permissions {
	modules: string[];
	maxDiscountPercent: number | null;
	refund: boolean | null;
	editPrices: boolean | null;
	viewReports: boolean | null;
	viewAccounting: boolean | null;
	changeSettings: boolean | null;
	erase: boolean | null;
	export: boolean | null;
	manageStaff: boolean | null;
}
interface Staff {
	id: string;
	name: string;
	enabled: boolean;
	role: "admin" | "cashier";
	permissions?: Permissions;
	storedPermissions?: Permissions | null;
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
	monthlySalesTarget: 0,
	defaultWarehouse: "Main",
	defaultBranch: "",
	receiptDesign: "classic",
	receiptFontSize: "normal",
	showInvoiceBarcode: false,
	receiptLogoText: "",
	disabledModules: [] as string[],
	backupSchedule: "off",
	backupKeep: 7,
	backupFolder: "",
	backupLastAt: "",
	backupLastFile: "",
	backupLastKind: "",
	digitalMode: "off",
	digitalPosId: "",
	digitalEnvironment: "sandbox",
	digitalToken: "",
	digitalEndpoint: "",
	digitalProvince: "",
	digitalSaleType: "",
	digitalScenario: "",
	licenseServerUrl: "",
	licenseKey: "",
	licenseToken: "",
	licenseDeviceId: "",
	licenseLastVerifiedAt: "",
	licenseRevoked: false,
});
const config = ref(blankConfig());
interface License {
	status: "trial" | "active" | "degraded" | "expired" | "revoked" | "invalid";
	plan: string;
	customer: string;
	expiry: string;
	modules: string[];
	entitledModules: string[];
	lastVerifiedAt: string;
	graceEndsAt: string;
	graceDaysLeft: number | null;
	daysToExpiry: number | null;
}
type View = {
	configured: boolean;
	account?: Staff;
	users: Staff[];
	settings?: typeof config.value;
	license?: License;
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
const pendingLayaway = ref<Record<string, unknown>>();
const settingsTab = ref("Store profile");
const settingsTabs = [
	"Store profile",
	"Tax",
	"Receipt",
	"Billing rules",
	"Payments",
	"Appearance",
	"Modules",
	"Subscription",
	"Loyalty/Promotions",
	"Digital invoicing",
	"Backup & data",
];
const perms = computed<Permissions | undefined>(() => account.value?.permissions);
const allowedModules = computed(() =>
	account.value ? accessibleModules(account.value, state.value?.settings || {}) : undefined,
);
// Subscription entitlements gate like the Modules toggles: optional
// modules outside the plan hide and their pages block. Overview,
// Billing and Settings are core and always stay. No license in the
// view (older host) means trial/full access.
const notEntitled = computed(() => {
	const entitled = state.value?.license?.modules;
	if (!entitled) return [];
	return optionalModules.filter((m) => !entitled.includes(m.id)).map((m) => m.id);
});
const navModules = computed(() =>
	visibleModules(
		account.value?.role || "cashier",
		[...(state.value?.settings?.disabledModules || []), ...notEntitled.value],
		allowedModules.value,
	),
);
const canOverview = computed(() => !!allowedModules.value?.includes("overview"));
const canSettings = computed(() => !!perms.value?.changeSettings);
const canStaff = computed(() => !!perms.value?.manageStaff);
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
interface BackupStatus {
	schedule: string;
	keep: number;
	folder: string;
	lastAt: string;
	lastFile: string;
	lastKind: string;
	passwordSet: boolean;
	due: boolean;
}
const backupStatus = ref<BackupStatus>();
const backupPasswordInput = ref("");
async function loadBackupStatus() {
	try {
		const result = await props.host.standalone!({ op: "backupStatus" });
		if (result.value) backupStatus.value = result.value as BackupStatus;
	} catch {
		backupStatus.value = undefined;
	}
}
async function backupAction(op: string, fields: Record<string, unknown> = {}) {
	if (busy.value) return;
	busy.value = true;
	error.value = notice.value = "";
	try {
		const result = await props.host.standalone!(plainPayload({ op, ...fields }));
		if (result.error || !result.value) throw Error(result.error || "No local response.");
		const value = result.value as Record<string, any>;
		if (value.cancelled) {
			notice.value = "Cancelled.";
			return;
		}
		if (value.settings) {
			state.value = value as View;
			config.value = { ...blankConfig(), ...state.value.settings };
		}
		if (value.backup) backupStatus.value = value.backup as BackupStatus;
		else if (value.schedule !== undefined) backupStatus.value = value as BackupStatus;
		if (op === "scheduledBackup" && value.path)
			notice.value =
				"Automatic backup saved (" +
				(value.kind === "portable"
					? "portable, restorable on another PC"
					: "encrypted copy for this PC") +
				") · " +
				value.path +
				(value.removed ? " · removed " + value.removed + " old backup(s)" : "");
		else if (op === "chooseBackupFolder") notice.value = "Backup folder saved.";
		else if (op === "setBackupPassword")
			notice.value = backupStatus.value?.passwordSet
				? "Backup password saved on this PC. Keep it somewhere safe — scheduled backups need it to restore."
				: "Backup password cleared. Scheduled backups will be encrypted copies for this PC only.";
	} catch (e) {
		error.value = e instanceof Error ? e.message : "Backup action failed.";
	} finally {
		busy.value = false;
		backupPasswordInput.value = "";
	}
}
// Fire-and-forget after unlock: never blocks signing in.
async function runDueBackup() {
	try {
		const result = await props.host.standalone!({ op: "scheduledBackup" });
		const value = result.value as Record<string, any> | undefined;
		if (value?.path) notice.value = "Automatic backup saved · " + value.path;
		else if (result.error) error.value = "Automatic backup failed: " + result.error;
	} catch {
		// Status stays visible in Settings → Backup & data.
	}
}
async function exportFullBook() {
	if (busy.value) return;
	if (!perms.value?.export) {
		error.value = "Export permission required. Ask the administrator.";
		return;
	}
	busy.value = true;
	error.value = notice.value = "";
	try {
		const result = await props.host.standalone!({ op: "records" });
		if (result.error || !result.value) throw Error(result.error || "Unable to open records");
		const entries = (result.value as { entries: Record<string, unknown>[] }).entries;
		const settings = state.value?.settings || config.value;
		const generated = new Intl.DateTimeFormat("sv-SE", {
			timeZone: settings.timezone,
		}).format(new Date());
		const sheets = exportSheets(entries, settings, generated);
		const blob = new Blob([xlsxBytes(sheets) as BlobPart], {
			type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		});
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download =
			(String(settings.company || "pos").replace(/[^A-Za-z0-9]+/g, "-") || "pos") +
			"-full-book-" +
			generated +
			".xlsx";
		link.click();
		URL.revokeObjectURL(url);
		notice.value =
			"Full book exported: " +
			sheets.length +
			" sheets, " +
			entries.length +
			" records. Give the .xlsx file to your accountant.";
	} catch (e) {
		error.value = e instanceof Error ? e.message : "Export failed.";
	} finally {
		busy.value = false;
	}
}
function convertQuote(quoteRow: Record<string, unknown>) {
	pendingQuote.value = quoteRow;
	navigate("billing");
}
function completeLayaway(layawayRow: Record<string, unknown>) {
	pendingLayaway.value = layawayRow;
	navigate("billing");
}
function navigate(next: string) {
	const target = moduleForPage(next);
	const disabled = expandDisabled([
		...(state.value?.settings?.disabledModules || []),
		...notEntitled.value,
	]);
	if (target?.optional && disabled.includes(target.id)) next = "overview";
	page.value = next;
	if (next === "overview" && canOverview.value) void loadDashboard();
	if (next === "settings") {
		void loadAppInfo();
		if (canSettings.value) void loadBackupStatus();
	}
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
		if (op === "unlock" && (result.value as { backupDue?: boolean }).backupDue) void runDueBackup();
		navigate(["add", "enable", "reset", "permissions"].includes(op) ? "staff" : "overview");
		if (op === "unlock") void refreshLicenseQuietly();
		if (["settings", "add", "enable", "reset", "permissions"].includes(op))
			notice.value = "Saved on this device.";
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
			"Add sample data? This adds a demo general store: 24 items, 8 customers, 5 suppliers, purchases, two weeks of sales (including udhaar), expenses, payments, cheques, quotes, orders, employees, a gift card, delivery, repair job and rental. Everything is marked DEMO- and your existing records are kept untouched.",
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

// Staff permission matrix editor (Staff → Permissions per cashier).
const permUser = ref<Staff>();
const permForm = ref<Permissions>();
const moduleLabel = (id: string) => standaloneModules.find((m) => m.id === id)?.label || id;
const permissionFlagLabels: [keyof Permissions, string][] = [
	["editPrices", "Can edit prices"],
	["viewReports", "Can view reports"],
	["viewAccounting", "Can view accounting"],
	["changeSettings", "Can change settings"],
	["erase", "Can erase store"],
	["export", "Can export / back up"],
	["manageStaff", "Can manage staff"],
];
function openPermissions(user: Staff) {
	permUser.value = user;
	const stored = user.storedPermissions;
	const effective = user.permissions;
	permForm.value = {
		modules: [...(stored?.modules || effective?.modules || ["billing", "quotations"])],
		maxDiscountPercent: stored ? stored.maxDiscountPercent : null,
		refund: stored ? stored.refund : null,
		editPrices: stored?.editPrices ?? effective?.editPrices ?? false,
		viewReports: stored?.viewReports ?? effective?.viewReports ?? false,
		viewAccounting: stored?.viewAccounting ?? effective?.viewAccounting ?? false,
		changeSettings: stored?.changeSettings ?? effective?.changeSettings ?? false,
		erase: stored?.erase ?? effective?.erase ?? false,
		export: stored?.export ?? effective?.export ?? false,
		manageStaff: stored?.manageStaff ?? effective?.manageStaff ?? false,
	};
}
function togglePermModule(id: string, checked: boolean) {
	if (!permForm.value) return;
	permForm.value.modules = checked
		? [...new Set([...permForm.value.modules, id])]
		: permForm.value.modules.filter((m) => m !== id);
}
async function savePermissions() {
	if (!permUser.value || !permForm.value) return;
	const max = permForm.value.maxDiscountPercent as unknown;
	await send("permissions", {
		id: permUser.value.id,
		permissions: {
			...permForm.value,
			maxDiscountPercent: max === "" || max == null ? null : Number(max),
		},
	});
	const fresh = state.value?.users.find((u) => u.id === permUser.value?.id);
	if (fresh) openPermissions(fresh);
}

// Subscription licensing. The renderer talks to the portal with
// fetch (like FBR digital invoicing); the host verifies the signed
// token before storing it. Trial = full access until activation.
const license = computed<License | undefined>(() => state.value?.license);
const activationKey = ref("");
const licenseDate = (iso: string) =>
	iso ? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" }).format(new Date(iso)) : "—";
const licenseBanner = computed(() => {
	const lic = license.value;
	if (!lic || !account.value) return "";
	if (lic.status === "trial")
		return "Trial — all modules are on. Activate a subscription in Settings → Subscription when you are ready.";
	if (lic.status === "revoked")
		return "This subscription was revoked by the license server. Billing still works; other modules are paused. See Settings → Subscription.";
	if (lic.status === "expired")
		return (
			"Your " +
			lic.plan +
			" subscription expired on " +
			licenseDate(lic.expiry) +
			". Billing still works; other modules are paused until you renew. See Settings → Subscription."
		);
	if (lic.status === "invalid")
		return "The stored license could not be verified. Billing still works; other modules are paused. Refresh it in Settings → Subscription.";
	if (lic.status === "degraded")
		return "License not verified for over 14 days, so modules outside Billing are paused. Connect to the internet and refresh in Settings → Subscription — billing and your data are unaffected.";
	if (lic.daysToExpiry !== null && lic.daysToExpiry <= 14)
		return (
			"Your " +
			lic.plan +
			" subscription expires in " +
			lic.daysToExpiry +
			" day(s) on " +
			licenseDate(lic.expiry) +
			"."
		);
	if (lic.graceDaysLeft !== null && lic.graceDaysLeft <= 7)
		return (
			"Offline grace: " +
			lic.graceDaysLeft +
			" day(s) left before modules outside Billing pause. Connect to the internet to refresh the license."
		);
	return "";
});
async function licenseOp(fields: Record<string, unknown>) {
	const result = await props.host.standalone!(plainPayload({ op: "license", ...fields }));
	if (result.error || !result.value) throw Error(result.error || "No local response.");
	state.value = result.value as View;
	if (state.value.settings) config.value = { ...blankConfig(), ...state.value.settings };
	// If the current page just lost its entitlement, fall back safely.
	navigate(page.value === "settings" ? "settings" : page.value);
}
async function portalPost(path: string, body: Record<string, unknown>) {
	const server = (config.value.licenseServerUrl || "").trim().replace(/\/+$/, "");
	if (!server) throw Error("Enter the license server URL first (from your subscription provider).");
	let response: Response;
	try {
		response = await fetch(server + path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
	} catch {
		throw Error(
			"Could not reach the license server. Check the URL and your internet connection — billing keeps working offline.",
		);
	}
	const data = (await response.json().catch(() => ({}))) as Record<string, any>;
	if (!response.ok && !data.status)
		throw Error(data.error || "License server error (" + response.status + ").");
	return data;
}
async function licenseAction(action: "activate" | "refresh" | "deactivate") {
	if (busy.value) return;
	if (
		action === "deactivate" &&
		!window.confirm(
			"Deactivate this subscription on this PC? The store returns to trial (all modules on) and the key can be activated on another PC.",
		)
	)
		return;
	busy.value = true;
	error.value = notice.value = "";
	try {
		if (action === "deactivate") {
			await licenseOp({ action });
			activationKey.value = "";
			notice.value = "Subscription deactivated on this PC. Trial mode: all modules are on.";
			return;
		}
		const deviceId =
			config.value.licenseDeviceId ||
			(globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : "device-" + Date.now());
		if (action === "activate") {
			const key = activationKey.value.trim();
			if (!key) throw Error("Enter the activation key from your subscription provider.");
			const data = await portalPost("/api/activate", { key, deviceId });
			if (data.status === "revoked")
				throw Error("This activation key has been revoked. Contact your subscription provider.");
			if (data.status === "expired")
				throw Error("This subscription has expired. Renew it, then activate again.");
			if (!data.token) throw Error(data.error || "The license server did not return a license.");
			await licenseOp({
				action,
				key,
				deviceId,
				serverUrl: config.value.licenseServerUrl.trim(),
				token: data.token,
			});
			activationKey.value = "";
			notice.value =
				"Subscription activated: " +
				(license.value?.plan || "") +
				" until " +
				licenseDate(license.value?.expiry || "") +
				".";
			return;
		}
		// Refresh: fresh signed token, or revoked/expired from the portal.
		const data = await portalPost("/api/verify", {
			key: config.value.licenseKey,
			deviceId,
		});
		if (data.status === "revoked") {
			await licenseOp({ action: "revoked" });
			throw Error(
				"This subscription was revoked by the license server. Billing still works; other modules are paused.",
			);
		}
		if (data.status === "expired")
			throw Error("This subscription has expired. Renew it, then refresh again.");
		if (!data.token) throw Error(data.error || "The license server did not return a license.");
		await licenseOp({ action, token: data.token });
		notice.value =
			"License refreshed. " +
			(license.value?.plan || "") +
			" until " +
			licenseDate(license.value?.expiry || "") +
			".";
	} catch (e) {
		error.value = e instanceof Error ? e.message : "License action failed.";
	} finally {
		busy.value = false;
	}
}
// Fire-and-forget after unlock when verification is a day old; a
// failed refresh is silent because the 14-day offline grace covers it.
async function refreshLicenseQuietly() {
	const lic = license.value;
	if (!lic || lic.status === "trial" || !config.value.licenseKey) return;
	const last = Date.parse(lic.lastVerifiedAt || "");
	if (Number.isFinite(last) && Date.now() - last < 86400000) return;
	try {
		const data = await portalPost("/api/verify", {
			key: config.value.licenseKey,
			deviceId: config.value.licenseDeviceId,
		});
		if (data.status === "revoked") await licenseOp({ action: "revoked" });
		else if (data.token) await licenseOp({ action: "refresh", token: data.token });
	} catch {
		// Offline: grace countdown in the banner covers it.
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
	if (canOverview.value) await loadDashboard();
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
				<p v-if="licenseBanner" class="sa-notice" role="status">
					<v-icon icon="mdi-card-account-details-outline" />{{ licenseBanner }}
					<button
						v-if="canSettings && page !== 'settings'"
						type="button"
						class="sa-btn sa-btn--ghost sa-btn--sm"
						@click="
							settingsTab = 'Subscription';
							navigate('settings');
						"
					>
						Subscription
					</button>
				</p>

				<fieldset :disabled="busy">
					<details v-if="perms?.export && page === 'overview'" class="sa-details">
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
						v-if="canSettings && page === 'settings'"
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
										>Monthly sales target<input
											v-model.number="config.monthlySalesTarget"
											type="number"
											min="0"
											step="1"
											placeholder="0 = off"
									/></label>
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
									<label class="sa-field"
										>Default warehouse<input
											v-model.trim="config.defaultWarehouse"
											maxlength="40"
											placeholder="Main"
									/></label>
									<label class="sa-field"
										>Default branch<input
											v-model.trim="config.defaultBranch"
											maxlength="40"
											placeholder="Branch code (optional)"
									/></label>
								</div>
								<p v-if="settingsTab === 'Billing rules'" class="sa-help">
									Billing spends stock from the default warehouse and tags sales with the
									default branch. Add warehouses and branches under Inventory; the warehouse
									or branch can be switched per sale when more than one exists.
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

							<section v-if="settingsTab === 'Subscription'" class="sa-card sa-form">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-card-account-details-outline" />Subscription
								</h2>
								<p class="sa-help">
									Until a subscription is activated this store runs in trial mode with every
									module on. Activating applies your plan's modules; Overview, Billing and
									Settings always stay on, billing is never blocked, and your data is never
									locked. The license verifies online and then works offline for 14 days at
									a time.
								</p>
								<div class="sa-grid">
									<div class="sa-field">
										Status
										<strong>
											{{
												license?.status === "trial"
													? "Trial — all modules on"
													: license?.status === "active"
														? "Active"
														: license?.status === "degraded"
															? "Offline grace ended — core modules only"
															: license?.status === "expired"
																? "Expired — core modules only"
																: license?.status === "revoked"
																	? "Revoked — core modules only"
																	: "Could not be verified — core modules only"
											}}
										</strong>
									</div>
									<div class="sa-field">
										Plan<strong>{{ license?.plan || "—" }}</strong>
									</div>
									<div v-if="license?.customer" class="sa-field">
										Customer<strong>{{ license.customer }}</strong>
									</div>
									<div class="sa-field">
										Expiry
										<strong>
											{{
												license?.status === "trial"
													? "No expiry (trial)"
													: licenseDate(license?.expiry || "")
											}}
											<template
												v-if="
													license?.daysToExpiry !== null &&
													license?.status === 'active'
												"
											>
												({{ license.daysToExpiry }} day(s) left)
											</template>
										</strong>
									</div>
									<div class="sa-field">
										Last verified
										<strong>{{
											license?.lastVerifiedAt
												? licenseDate(license.lastVerifiedAt)
												: "Never"
										}}</strong>
									</div>
									<div v-if="license && license.status !== 'trial'" class="sa-field">
										Offline grace
										<strong>
											<template v-if="license.status === 'active'">
												{{ license.graceDaysLeft }} day(s) left (until
												{{ licenseDate(license.graceEndsAt) }})
											</template>
											<template v-else>Ended — connect and refresh</template>
										</strong>
									</div>
								</div>
								<div class="sa-field">
									Modules in this plan
									<div class="sa-grid">
										<span
											v-for="mod in standaloneModules"
											:key="mod.id"
											class="sa-check sa-check--plain"
										>
											<v-icon
												:icon="
													license?.modules.includes(mod.id)
														? 'mdi-check-circle-outline'
														: 'mdi-lock-outline'
												"
											/>
											{{ mod.label }}
											<small v-if="!mod.optional">(always on)</small>
										</span>
									</div>
								</div>
								<div class="sa-grid">
									<label class="sa-field"
										>License server URL<input
											v-model.trim="config.licenseServerUrl"
											type="url"
											maxlength="300"
											placeholder="https://license.example.com"
											autocomplete="off"
									/></label>
									<label class="sa-field"
										>Activation key<input
											v-model.trim="activationKey"
											maxlength="120"
											:placeholder="
												config.licenseKey
													? 'Activated key on file — enter a new key to change plan'
													: 'XXXX-XXXX-XXXX-XXXX'
											"
											autocomplete="off"
									/></label>
								</div>
								<p class="sa-help">
									Save settings keeps the server URL. Activate, Refresh and Deactivate apply
									immediately and need an internet connection (except Deactivate).
								</p>
								<div class="sa-btn-row">
									<button
										type="button"
										class="sa-btn"
										:disabled="busy"
										@click="licenseAction('activate')"
									>
										<v-icon icon="mdi-key-outline" />Activate
									</button>
									<button
										v-if="config.licenseKey"
										type="button"
										class="sa-btn sa-btn--ghost"
										:disabled="busy"
										@click="licenseAction('refresh')"
									>
										<v-icon icon="mdi-refresh" />Refresh license
									</button>
									<button
										v-if="config.licenseKey"
										type="button"
										class="sa-btn sa-btn--ghost"
										:disabled="busy"
										@click="licenseAction('deactivate')"
									>
										<v-icon icon="mdi-key-remove-outline" />Deactivate
									</button>
								</div>
							</section>

							<section v-if="settingsTab === 'Digital invoicing'" class="sa-card sa-form">
								<h2 class="sa-section-title">
									<v-icon icon="mdi-file-certificate-outline" />Digital invoicing (FBR /
									PRA)
								</h2>
								<p class="sa-help">
									Pakistan tax compliance for registered retailers. Sales are never blocked:
									every sale queues locally with a QR code on the receipt, and you submit
									the queue when online. Registration, the POS ID and the API token come
									from FBR IRIS (digital invoicing) or the PRA portal after sandbox testing
									— this app cannot register the store for you. The token is stored only in
									the encrypted workspace settings and is never printed or exported.
								</p>
								<div class="sa-grid">
									<label class="sa-field"
										>Mode<select v-model="config.digitalMode">
											<option value="off">Off</option>
											<option value="FBR">FBR Digital Invoicing</option>
											<option value="PRA">PRA POS</option>
										</select></label
									>
									<label class="sa-field"
										>Environment<select v-model="config.digitalEnvironment">
											<option value="sandbox">Sandbox</option>
											<option value="production">Production</option>
										</select></label
									>
									<label class="sa-field"
										>POS ID<input
											v-model.trim="config.digitalPosId"
											maxlength="40"
											placeholder="Registered POS ID"
									/></label>
									<label class="sa-field"
										>API token<input
											v-model.trim="config.digitalToken"
											type="password"
											autocomplete="off"
											maxlength="1000"
											placeholder="Bearer token from IRIS / PRA"
									/></label>
									<label class="sa-field"
										>Endpoint (optional override)<input
											v-model.trim="config.digitalEndpoint"
											maxlength="300"
											placeholder="Blank = authority default"
									/></label>
									<label class="sa-field"
										>Province<input
											v-model.trim="config.digitalProvince"
											maxlength="60"
											placeholder="e.g. PUNJAB"
									/></label>
									<label class="sa-field"
										>Sale type (FBR)<input
											v-model.trim="config.digitalSaleType"
											maxlength="120"
											placeholder="Goods at standard rate (default)"
									/></label>
									<label class="sa-field"
										>Sandbox scenario (FBR)<input
											v-model.trim="config.digitalScenario"
											maxlength="20"
											placeholder="SN001"
									/></label>
								</div>
								<p class="sa-help">
									Seller NTN/CNIC and address come from Store profile. Item HS codes are set
									per item in Inventory → Items (hsCode); unmapped items send a placeholder
									and the authority will reject them until mapped. Save settings, then
									submit the queue below.
								</p>
								<DigitalQueue
									v-if="state?.settings"
									:host="host"
									:settings="state.settings"
								/>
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
									purchases, sales history, expenses, khata, cheques, employees, gift card, delivery, job, rental) marked DEMO- for
									testing. Your own records are not changed.
								</p>
								<div v-if="perms?.export" class="sa-app-info">
									<p class="sa-app-info-title">
										<v-icon icon="mdi-file-export-outline" />Export full book
									</p>
									<p class="sa-help">
										One Excel workbook for your accountant: sales, journal, trial balance,
										profit &amp; loss, balance sheet, party balances, stock, tax and every
										register, exactly as recorded.
									</p>
									<div class="sa-btn-row">
										<button
											type="button"
											class="sa-btn"
											:disabled="busy"
											@click="exportFullBook"
										>
											<v-icon icon="mdi-microsoft-excel" />Export full book (.xlsx)
										</button>
									</div>
								</div>
								<div class="sa-app-info">
									<p class="sa-app-info-title">
										<v-icon icon="mdi-cloud-upload-outline" />Automatic backup &amp; cloud
										copy
									</p>
									<p class="sa-help">
										Choose a folder inside OneDrive or Google Drive and scheduled backups
										become cloud copies automatically. A backup runs after unlock when one
										is due. With a backup password set, each backup is a portable file you
										can restore on another PC; without one it is an encrypted copy
										readable only on this PC. Old automatic backups in that folder are
										deleted beyond the keep count.
									</p>
									<div class="sa-grid">
										<label class="sa-field"
											>Schedule<select v-model="config.backupSchedule">
												<option value="off">Off</option>
												<option value="daily">Daily</option>
												<option value="weekly">Weekly</option>
											</select></label
										>
										<label class="sa-field"
											>Keep last backups<input
												v-model.number="config.backupKeep"
												type="number"
												min="1"
												max="60"
										/></label>
									</div>
									<p class="sa-help">
										Backup folder:
										<code class="sa-data-path">{{
											backupStatus?.folder || config.backupFolder || "Not chosen yet"
										}}</code>
									</p>
									<p class="sa-help" role="status">
										<template v-if="backupStatus?.lastAt">
											Last automatic backup:
											{{ new Date(backupStatus.lastAt).toLocaleString() }} ({{
												backupStatus.lastKind === "portable"
													? "portable"
													: "encrypted copy"
											}}) · {{ backupStatus.lastFile }}
										</template>
										<template v-else>No automatic backup yet.</template>
										Backup password:
										{{ backupStatus?.passwordSet ? "set" : "not set" }}.
									</p>
									<div class="sa-btn-row">
										<button
											type="button"
											class="sa-btn sa-btn--ghost"
											:disabled="busy"
											@click="backupAction('chooseBackupFolder')"
										>
											<v-icon icon="mdi-folder-outline" />Choose backup folder
										</button>
										<button
											type="button"
											class="sa-btn sa-btn--ghost"
											:disabled="busy || !(backupStatus?.folder || config.backupFolder)"
											@click="backupAction('scheduledBackup', { force: true })"
										>
											<v-icon icon="mdi-backup-restore" />Back up now to folder
										</button>
									</div>
									<div class="sa-grid">
										<label class="sa-field"
											>Backup password (12+ characters)<input
												v-model="backupPasswordInput"
												type="password"
												autocomplete="new-password"
												placeholder="Stored encrypted on this PC only"
										/></label>
									</div>
									<div class="sa-btn-row">
										<button
											type="button"
											class="sa-btn sa-btn--ghost"
											:disabled="busy || backupPasswordInput.trim().length < 12"
											@click="
												backupAction('setBackupPassword', {
													password: backupPasswordInput,
												})
											"
										>
											<v-icon icon="mdi-shield-key-outline" />Save backup password
										</button>
										<button
											type="button"
											class="sa-btn sa-btn--ghost"
											:disabled="busy || !backupStatus?.passwordSet"
											@click="backupAction('setBackupPassword', { password: '' })"
										>
											Clear backup password
										</button>
									</div>
									<p class="sa-help">
										Schedule and keep count apply when you press Save settings below.
									</p>
								</div>
								<div v-if="perms?.erase" class="sa-danger-zone">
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

					<template v-else-if="canStaff && page === 'staff'">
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
											@click="openPermissions(u)"
										>
											Permissions
										</button>
										<span v-else class="sa-chip">Full access</span>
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
							v-if="permUser && permForm"
							class="sa-card sa-form"
							style="margin-top: 20px"
							@submit.prevent="savePermissions"
						>
							<h2 class="sa-section-title">
								<v-icon icon="mdi-shield-account-outline" />Permissions · {{ permUser.name }}
							</h2>
							<p class="sa-help">
								Module access and limits for this user only. The administrator always has full
								access. A cashier with no saved matrix keeps the defaults: Billing +
								Quotations, the store discount limit and the store refund setting. Reports
								also need "Can view reports", Accounting "Can view accounting", Settings "Can
								change settings" and Staff "Can manage staff".
							</p>
							<div class="sa-field">
								Module access
								<div class="sa-grid">
									<label
										v-for="id in permissionModules"
										:key="id"
										class="sa-check sa-check--plain"
									>
										<input
											type="checkbox"
											:checked="permForm.modules.includes(id)"
											@change="
												togglePermModule(
													id,
													($event.target as HTMLInputElement).checked,
												)
											"
										/>
										{{ moduleLabel(id) }}
									</label>
								</div>
							</div>
							<div class="sa-grid">
								<label class="sa-field"
									>Max discount % (blank = store default)<input
										v-model.number="permForm.maxDiscountPercent"
										type="number"
										min="0"
										max="100"
										step="0.5"
										:placeholder="
											String(state?.settings?.maxCashierDiscountPercent ?? 100)
										"
								/></label>
								<label class="sa-field"
									>Can refund<select
										:value="
											permForm.refund === null
												? 'default'
												: permForm.refund
													? 'yes'
													: 'no'
										"
										@change="
											permForm.refund =
												($event.target as HTMLSelectElement).value === 'default'
													? null
													: ($event.target as HTMLSelectElement).value === 'yes'
										"
									>
										<option value="default">Store default</option>
										<option value="yes">Yes</option>
										<option value="no">No</option>
									</select></label
								>
							</div>
							<div class="sa-grid">
								<label
									v-for="[flag, label] in permissionFlagLabels"
									:key="flag"
									class="sa-check sa-check--plain"
								>
									<input v-model="permForm[flag]" type="checkbox" /> {{ label }}
								</label>
							</div>
							<div class="sa-btn-row">
								<button class="sa-btn">
									<v-icon icon="mdi-content-save-outline" />Save permissions
								</button>
								<button
									type="button"
									class="sa-btn sa-btn--ghost"
									@click="
										permUser = undefined;
										permForm = undefined;
									"
								>
									Close
								</button>
							</div>
						</form>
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
							pageModule?.component && state.settings && allowedModules?.includes(pageModule.id)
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
							:layaway-load="pendingLayaway"
							@convert-quote="convertQuote"
							@quote-loaded="pendingQuote = undefined"
							@complete-layaway="completeLayaway"
							@layaway-loaded="pendingLayaway = undefined"
						/>
					</div>

					<template v-else-if="state.settings">
						<LocalDashboard
							v-if="canOverview && dashboardEntries"
							:entries="dashboardEntries"
							:settings="state.settings"
							style="margin-top: 20px"
							@navigate="navigate"
						/>
						<div v-if="!canOverview" class="sa-stats" style="margin-top: 20px">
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
						<section v-if="!canOverview" class="sa-card" style="margin-top: 20px">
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
							v-if="admin && canOverview && dashboardEntries && !hasItems"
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
						<section v-if="perms?.export" class="sa-card" style="margin-top: 20px">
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
				<p v-if="licenseBanner" class="sa-notice" role="status">
					<v-icon icon="mdi-card-account-details-outline" />{{ licenseBanner }}
					<button
						v-if="canSettings && page !== 'settings'"
						type="button"
						class="sa-btn sa-btn--ghost sa-btn--sm"
						@click="
							settingsTab = 'Subscription';
							navigate('settings');
						"
					>
						Subscription
					</button>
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
