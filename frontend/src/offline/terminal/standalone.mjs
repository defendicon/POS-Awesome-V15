import { erpLink } from "./erpLink.mjs";
import { summary, bill, drawer, postDrawer } from "./billing.mjs";
import { inventory, columns, applyRows } from "./records.mjs";
import { seedSampleData } from "./sampleData.mjs";
import { backupDue, backupSchedules, backupStatus } from "./backup.mjs";
import {
	canSaveKindLicensed,
	canUseModule,
	licenseState,
	verifyToken,
} from "./license.mjs";
import {
	canAccessModule,
	canReadBook,
	canSaveKind,
	effectivePermissions,
	normalizePermissions,
} from "./permissions.mjs";
// Host-independent local identity and settings. The host owns storage and PIN derivation.
function requireLocal(condition, message) {
	if (!condition) throw Error("Standalone: " + message);
}
function label(input, field) {
	const value = typeof input === "string" ? input.trim() : "";
	requireLocal(
		value && value.length <= 80 && !/\p{Cc}/u.test(value),
		"Check " + field + ".",
	);
	return value;
}
// Optional store-profile / customization settings. Every field defaults
// when undefined so backups created before these settings existed still
// restore, and unknown keys are dropped by this whitelist.
function optText(input, field, max, fallback = "") {
	if (input == null || input === "") return fallback;
	const value = String(input).replace(/\r/g, "").trim();
	if (!value) return fallback;
	requireLocal(
		value.length <= max &&
			// eslint-disable-next-line no-control-regex
			!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value),
		"Check " + field + ".",
	);
	return value;
}
function optPercent(input, field, fallback) {
	if (input == null || input === "") return fallback;
	const value = Number(input);
	requireLocal(
		Number.isFinite(value) && value >= 0 && value <= 100,
		"Check " + field + " (0 to 100).",
	);
	return Math.round(value * 100) / 100;
}
function optNumber(input, field, fallback, max) {
	if (input == null || input === "") return fallback;
	const value = Number(input);
	requireLocal(
		Number.isFinite(value) && value >= 0 && value <= max,
		"Check " + field + ".",
	);
	return Math.round(value * 100) / 100;
}
// `preserve` carries host-owned fields (backup folder chosen through the
// native picker, last-backup status) that a settings form must not forge;
// when absent (setup, portable restore) the stored values are validated.
function settings(input, preserve) {
	const currency = label(input?.currency, "currency").toUpperCase();
	requireLocal(
		/^[A-Z]{3}$/.test(currency),
		"Enter a three-letter currency code.",
	);
	requireLocal(
		Number.isInteger(input.precision) &&
			input.precision >= 0 &&
			input.precision <= 4,
		"Use 0 to 4 decimal places.",
	);
	const timezone = label(input.timezone, "time zone");
	try {
		new Intl.DateTimeFormat("en", { timeZone: timezone });
	} catch {
		throw Error("Standalone: Check the time zone.");
	}
	const cash = label(input.cash, "cash payment method");
	const bank = input.bank ? label(input.bank, "second payment method") : "";
	requireLocal(
		cash.toLowerCase() !== bank.toLowerCase(),
		"Payment methods must be different.",
	);
	const invoicePrefix = optText(
		input.invoicePrefix,
		"invoice prefix",
		6,
		"S",
	);
	requireLocal(
		/^[A-Za-z0-9]{1,6}$/.test(invoicePrefix),
		"Check invoice prefix.",
	);
	const paperWidth = String(input.paperWidth ?? "80");
	requireLocal(
		["58", "80"].includes(paperWidth),
		"Paper width must be 58 or 80 mm.",
	);
	const accent = optText(input.accent, "accent colour", 7, "#14a091");
	requireLocal(
		/^#[0-9a-fA-F]{6}$/.test(accent),
		"Accent colour must be a hex colour.",
	);
	const density = optText(input.density, "density", 12, "comfortable");
	requireLocal(
		["comfortable", "compact"].includes(density),
		"Check density.",
	);
	const receiptDesign = optText(
		input.receiptDesign,
		"receipt design",
		12,
		"classic",
	);
	requireLocal(
		["classic", "modern", "compact", "detailed", "minimal"].includes(
			receiptDesign,
		),
		"Check receipt design.",
	);
	const receiptFontSize = optText(
		input.receiptFontSize,
		"receipt font size",
		12,
		"normal",
	);
	requireLocal(
		["small", "normal", "large"].includes(receiptFontSize),
		"Check receipt font size.",
	);
	const backupSchedule = optText(
		input.backupSchedule,
		"backup schedule",
		12,
		"off",
	);
	requireLocal(
		backupSchedules.includes(backupSchedule),
		"Check backup schedule.",
	);
	const backupKeep =
		input.backupKeep == null || input.backupKeep === ""
			? 7
			: Number(input.backupKeep);
	requireLocal(
		Number.isInteger(backupKeep) && backupKeep >= 1 && backupKeep <= 60,
		"Keep 1 to 60 automatic backups.",
	);
	const disabledModules = Array.isArray(input.disabledModules)
		? [
				...new Set(
					input.disabledModules.filter(
						(id) =>
							typeof id === "string" &&
							/^[a-z][a-z-]{0,39}$/.test(id),
					),
				),
			].slice(0, 20)
		: [];
	const digitalMode = optText(
		input.digitalMode,
		"digital invoicing mode",
		8,
		"off",
	);
	requireLocal(
		["off", "FBR", "PRA"].includes(digitalMode),
		"Check digital invoicing mode.",
	);
	const digitalEnvironment = optText(
		input.digitalEnvironment,
		"digital invoicing environment",
		12,
		"sandbox",
	);
	requireLocal(
		["sandbox", "production"].includes(digitalEnvironment),
		"Check digital invoicing environment.",
	);
	const digitalEndpoint = optText(
		input.digitalEndpoint,
		"digital invoicing endpoint",
		300,
	);
	if (digitalEndpoint) {
		let url = null;
		try {
			url = new URL(digitalEndpoint);
		} catch {
			url = null;
		}
		requireLocal(
			url &&
				(url.protocol === "https:" ||
					(url.protocol === "http:" &&
						["localhost", "127.0.0.1"].includes(url.hostname))),
			"Digital invoicing endpoint must be HTTPS (or the local PRA component).",
		);
	}
	const labelSize = optText(input.labelSize, "label size", 12, "50x30");
	requireLocal(
		["38x25", "50x30", "A4"].includes(labelSize),
		"Check label size.",
	);
	// Subscription licensing. The server URL is editable in Settings;
	// the key/token/device/verification fields are written only by the
	// license op (preserve), so the settings form cannot forge them.
	// Defaults are the trial state: full access, nothing activated.
	const licenseServerUrl = optText(
		input.licenseServerUrl,
		"license server URL",
		300,
	).replace(/\/+$/, "");
	if (licenseServerUrl) {
		let url = null;
		try {
			url = new URL(licenseServerUrl);
		} catch {
			url = null;
		}
		requireLocal(
			url &&
				(url.protocol === "https:" ||
					(url.protocol === "http:" &&
						["localhost", "127.0.0.1"].includes(url.hostname))),
			"License server URL must be HTTPS (or localhost for testing).",
		);
	}
	return {
		phone: optText(input.phone, "phone", 40),
		address: optText(input.address, "address", 200),
		taxId: optText(input.taxId, "tax ID", 40),
		receiptHeader: optText(input.receiptHeader, "receipt header", 240),
		receiptFooter: optText(input.receiptFooter, "receipt footer", 240),
		returnPolicy: optText(input.returnPolicy, "return policy", 300),
		taxName: optText(input.taxName, "tax name", 30, "Tax"),
		defaultTaxRate: optPercent(input.defaultTaxRate, "default tax rate", 0),
		invoicePrefix,
		paperWidth,
		autoPrint: input.autoPrint === true,
		showCustomerOnReceipt: input.showCustomerOnReceipt !== false,
		showCashierOnReceipt: input.showCashierOnReceipt !== false,
		maxCashierDiscountPercent: optPercent(
			input.maxCashierDiscountPercent,
			"max cashier discount",
			100,
		),
		requireShift: input.requireShift === true,
		labelSize,
		loyaltyEnabled: input.loyaltyEnabled === true,
		loyaltyPointsPer100: optNumber(
			input.loyaltyPointsPer100,
			"loyalty points per 100",
			1,
			1000,
		),
		loyaltyPointValue: optNumber(
			input.loyaltyPointValue,
			"loyalty point value",
			1,
			1000,
		),
		cashierCanRefund: input.cashierCanRefund === true,
		// Monthly sales target for Reports → Budget vs Actual and the
		// dashboard progress bar; 0 (default) hides both.
		monthlySalesTarget: optNumber(
			input.monthlySalesTarget,
			"monthly sales target",
			0,
			1000000000,
		),
		// FBR/PRA digital invoicing. The API token lives only in the
		// encrypted workspace settings: it is never printed on a
		// receipt, exported in the full book, or sent to ERPNext.
		digitalMode,
		digitalPosId: optText(input.digitalPosId, "POS ID", 40),
		digitalEnvironment,
		digitalToken: optText(input.digitalToken, "API token", 1000),
		digitalEndpoint,
		digitalProvince: optText(input.digitalProvince, "province", 60),
		digitalSaleType: optText(input.digitalSaleType, "sale type", 120),
		digitalScenario: optText(input.digitalScenario, "scenario ID", 20),
		// Inventory core defaults: billing spends stock from this
		// warehouse and tags sales with this branch unless overridden.
		defaultWarehouse: optText(
			input.defaultWarehouse,
			"default warehouse",
			40,
			"Main",
		),
		defaultBranch: optText(input.defaultBranch, "default branch", 40),
		receiptDesign,
		receiptFontSize,
		showInvoiceBarcode: input.showInvoiceBarcode === true,
		receiptLogoText: optText(
			input.receiptLogoText,
			"receipt logo text",
			24,
		),
		accent,
		density,
		currencySymbol: optText(input.currencySymbol, "currency symbol", 6),
		company: label(input.company, "company name"),
		warehouse: label(input.warehouse, "warehouse"),
		priceList: label(input.priceList, "price list"),
		customer: label(input.customer, "default customer"),
		currency,
		timezone,
		precision: input.precision,
		cash,
		bank,
		allowNegativeStock: input.allowNegativeStock === true,
		disabledModules,
		backupSchedule,
		backupKeep,
		backupFolder: optText(
			preserve?.backupFolder ?? input.backupFolder,
			"backup folder",
			500,
		),
		backupLastAt: optText(
			preserve?.backupLastAt ?? input.backupLastAt,
			"last backup time",
			40,
		),
		backupLastFile: optText(
			preserve?.backupLastFile ?? input.backupLastFile,
			"last backup file",
			500,
		),
		backupLastKind: optText(
			preserve?.backupLastKind ?? input.backupLastKind,
			"last backup kind",
			20,
		),
		licenseServerUrl,
		licenseKey: optText(
			preserve?.licenseKey ?? input.licenseKey,
			"activation key",
			120,
		),
		licenseToken: optText(
			preserve?.licenseToken ?? input.licenseToken,
			"license token",
			4000,
		),
		licenseDeviceId: optText(
			preserve?.licenseDeviceId ?? input.licenseDeviceId,
			"license device",
			80,
		),
		licenseLastVerifiedAt: optText(
			preserve?.licenseLastVerifiedAt ?? input.licenseLastVerifiedAt,
			"license last verified",
			40,
		),
		licenseRevoked:
			(preserve?.licenseRevoked ?? input.licenseRevoked) === true,
	};
}
function checkPin(pin) {
	requireLocal(
		typeof pin === "string" && /^\d{6,12}$/.test(pin),
		"Enter a PIN of 6 to 12 digits.",
	);
}
const identity = ({ id, name, role, enabled }) => ({ id, name, role, enabled });
// Signed-in identity carries the resolved permission matrix (nav and
// button visibility in the renderer; enforcement stays here) plus
// the stored matrix for the Staff editor (null = follow settings).
const staffIdentity = (user, settings) => ({
	...identity(user),
	permissions: effectivePermissions(user, settings),
	storedPermissions: normalizePermissions(user.permissions) ?? null,
});

export function standalone({
	background,
	connectERP,
	load,
	save,
	readBook,
	writeBook,
	backup,
	chooseBackupFolder,
	setBackupPassword,
	hasBackupPassword,
	scheduledBackup,
	exportPortable,
	importPortable,
	confirmRestore,
	restoreEmpty,
	eraseAll,
	createPin,
	verifyPin,
	verifyLicense,
	licensePublicKey,
	generate,
	now = Date.now,
}) {
	const link = erpLink(connectERP);
	let active,
		busy = false,
		epoch = 0;
	function lock() {
		epoch++;
		void link
			.disconnect()
			.catch(() => console.warn("ERPNext logout failed"));
		active = undefined;
	}
	async function run(data) {
		const op = data?.op;
		if (op === "lock") {
			lock();
			return { locked: true };
		}
		requireLocal(!busy, "Another action is in progress.");
		busy = true;
		const ticket = epoch;
		const check = () => requireLocal(epoch === ticket, "Session locked.");
		try {
			const row = await load();
			const state = row?.value;
			check();
			if (row)
				requireLocal(
					state?.version === 1 &&
						state.users?.some(
							(u) => u.role === "admin" && u.enabled,
						),
					"Storage needs recovery. Keep your database.",
				);
			const status = () => ({
				configured: !!state,
				local: state?.local === true,
				users:
					state?.users.filter((u) => u.enabled).map(identity) ?? [],
			});
			if (op === "status") return status();
			if (op === "exportPortable" || op === "importPortable") {
				const password = data.password;
				requireLocal(
					typeof password === "string" &&
						password.trim().length >= 12 &&
						password.length <= 256,
					"Use a recovery password of 12–256 characters.",
				);
				if (op === "exportPortable") {
					requireLocal(
						state?.local &&
							state.users.some(
								(u) =>
									u.id === active &&
									u.enabled &&
									effectivePermissions(u, state.settings)
										.export,
							),
						"Administrator access required, or the export permission.",
					);
					requireLocal(
						exportPortable,
						"Portable backup unavailable.",
					);
					const book = await readBook(state.id);
					check();
					const result = await exportPortable(
						{
							version: 1,
							created: now(),
							workspace: row,
							book: { ...book, company: state.id },
						},
						password,
						check,
					);
					check();
					return result;
				}
				requireLocal(!row, "Restore requires an empty workspace.");
				requireLocal(
					importPortable && confirmRestore && restoreEmpty,
					"Restore unavailable.",
				);
				const payload = await importPortable(password, check);
				if (!payload) return { cancelled: true };
				const { workspace, book } = payload,
					company = workspace?.value;
				const valid = (ok) =>
					requireLocal(
						ok,
						"Invalid or incompatible portable backup.",
					);
				valid(
					payload.version === 1 &&
						Number.isSafeInteger(payload.created) &&
						workspace?.tag === "standalone-v1" &&
						Number.isSafeInteger(workspace.revision) &&
						workspace.revision > 0,
				);
				valid(
					company?.version === 1 &&
						typeof company.id === "string" &&
						company.id &&
						Array.isArray(company.users) &&
						company.users.filter(
							(u) => u.role === "admin" && u.enabled,
						).length === 1,
				);
				valid(
					new Set(company.users.map((u) => u.id)).size ===
						company.users.length,
				);
				for (const u of company.users) {
					label(u.name, "user name");
					valid(
						typeof u.id === "string" &&
							u.id &&
							["cashier", "admin"].includes(u.role) &&
							typeof u.enabled === "boolean" &&
							/^[a-f0-9]{48}$/.test(u.pin?.salt) &&
							/^[a-f0-9]{64}$/.test(u.pin?.hash),
					);
				}
				for (const u of company.users)
					if (u.permissions !== undefined)
						u.permissions = normalizePermissions(u.permissions);
				company.settings = settings(company.settings);
				company.local = true;
				valid(
					book?.company === company.id &&
						Number.isSafeInteger(book.revision) &&
						book.revision >= 0 &&
						Array.isArray(book.entries),
				);
				valid(
					book.entries.every(
						(r) =>
							Object.hasOwn(columns, r.kind) ||
							["Open", "Close", "Sale", "Return"].includes(
								r.kind,
							),
					),
				);
				inventory(book.entries);
				summary(book.entries, company.settings.precision);
				drawer(book, company.settings);
				check();
				if (
					!(await confirmRestore({
						company: company.settings.company,
						created: payload.created,
						count: book.entries.length,
					}))
				)
					return { cancelled: true };
				check();
				await restoreEmpty(workspace, book, check);
				lock();
				return { restored: true };
			}
			if (op === "erp" || op === "local") {
				lock();
				if (state && state.local !== (op === "local"))
					await save(row.revision, {
						...state,
						local: op === "local",
					});
				return { ...status(), local: op === "local" };
			}
			const account = async (role) => {
				const name = label(data.name, "user name");
				requireLocal(
					!state?.users.some(
						(u) => u.name.toLowerCase() === name.toLowerCase(),
					),
					"User already exists.",
				);
				checkPin(data.pin);
				return {
					name,
					role,
					id: generate(),
					enabled: true,
					pin: await createPin(data.pin),
					failures: 0,
					until: 0,
				};
			};
			const view = (company, user) => ({
				local: true,
				configured: true,
				// Effective subscription (trial/full access until a
				// license is activated); drives nav + banner in the UI.
				license: licenseState(
					settings(company.settings),
					now(),
					verifyLicense,
					licensePublicKey,
				),
				account: staffIdentity(user, company.settings),
				// Fill customization defaults for workspaces created before them.
				settings: settings(company.settings),
				companyId: company.id,
				users: effectivePermissions(user, company.settings).manageStaff
					? company.users.map((u) =>
							staffIdentity(u, company.settings),
						)
					: [],
			});
			if (op === "setup") {
				requireLocal(!row, "This device already has a company.");
				const config = settings(data.settings);
				const admin = await account("admin");
				const company = {
					version: 1,
					id: generate(),
					settings: config,
					users: [admin],
					local: true,
				};
				check();
				await save(0, company);
				check();
				active = admin.id;
				return view(company, admin);
			}
			requireLocal(state?.local, "Select standalone mode first.");
			const find = (id) => state.users.find((u) => u.id === id);
			const persist = async () => {
				check();
				await save(row.revision, state);
				check();
			};
			if (op === "unlock") {
				const user = find(data.id);
				requireLocal(
					!active && user?.enabled,
					"Select an enabled user.",
				);
				requireLocal(
					user.until <= now(),
					"Too many attempts. Try again in a minute.",
				);
				checkPin(data.pin);
				if (!(await verifyPin(data.pin, user.pin))) {
					if (++user.failures >= 5) {
						user.until = now() + 60000;
						user.failures = 0;
					}
					await persist();
					throw Error("Standalone: Incorrect PIN.");
				}
				user.failures = user.until = 0;
				await persist();
				active = user.id;
				return {
					...view(state, user),
					// The UI runs a due scheduled backup right after
					// unlock (op "scheduledBackup") so unlocking itself
					// is never delayed by a slow synced folder.
					backupDue: backupDue(settings(state.settings), now()),
				};
			}
			const admin = find(active);
			// Manager approval: a signed-in cashier can verify the admin
			// PIN (e.g. discount above limit) without unlocking as admin.
			// Same failure lockout as unlock, on the admin record.
			const verifyAdmin = async (pin) => {
				const boss = state.users.find(
					(u) => u.role === "admin" && u.enabled,
				);
				requireLocal(admin?.enabled && boss, "Unlock the workspace.");
				requireLocal(
					boss.until <= now(),
					"Too many attempts. Try again in a minute.",
				);
				checkPin(pin);
				if (!(await verifyPin(pin, boss.pin))) {
					if (++boss.failures >= 5) {
						boss.until = now() + 60000;
						boss.failures = 0;
					}
					await persist();
					throw Error("Standalone: Incorrect admin PIN.");
				}
				boss.failures = boss.until = 0;
				await persist();
				return true;
			};
			if (op === "verifyAdminPin") {
				await verifyAdmin(data.pin);
				return { verified: true };
			}
			if (op === "billing") {
				requireLocal(admin?.enabled, "Unlock the workspace.");
				// Module access: sales/refunds/etc. need Billing; quotes
				// need Quotations (or Billing); the read needs either.
				const quoteOnly = data.quote || data.quoteStatus;
				// Phase 4E vertical actions live in Operations.
				const opsOnly =
					data.jobComplete ||
					data.recurringGenerate ||
					data.onlineImport;
				requireLocal(
					opsOnly
						? canAccessModule(admin, state.settings, "operations")
						: quoteOnly
							? canAccessModule(
									admin,
									state.settings,
									"quotations",
								) ||
								canAccessModule(
									admin,
									state.settings,
									"billing",
								)
							: canAccessModule(
									admin,
									state.settings,
									"billing",
								) ||
								(!data.sale &&
									!data.refund &&
									!data.customerSave &&
									!data.giftIssue &&
									!data.layawayCreate &&
									!data.layawayCancel &&
									!data.deliveryCreate &&
									!data.installmentCreate &&
									canAccessModule(
										admin,
										state.settings,
										"quotations",
									)),
					"Administrator access required, or Billing module access.",
				);
				// Subscription entitlements gate like disabledModules:
				// sales, refunds and till customer saves are core and
				// never blocked; quotes need Quotations, the Phase 4C/4E
				// till actions need Operations.
				const lic = licenseState(
					settings(state.settings),
					now(),
					verifyLicense,
					licensePublicKey,
				);
				if (data.quote || data.quoteStatus)
					requireLocal(
						canUseModule(lic, "quotations"),
						"Quotations is not included in your subscription. See Settings → Subscription.",
					);
				if (
					data.giftIssue ||
					data.layawayCreate ||
					data.layawayCancel ||
					data.deliveryCreate ||
					data.installmentCreate ||
					data.jobComplete ||
					data.recurringGenerate ||
					data.onlineImport
				)
					requireLocal(
						canUseModule(lic, "operations"),
						"Operations is not included in your subscription. See Settings → Subscription.",
					);
				if (data.sale) delete data.sale.adminApproved;
				if (data.sale?.adminPin) {
					await verifyAdmin(data.sale.adminPin);
					data.sale.adminApproved = true;
					delete data.sale.adminPin;
				}
				const book = await readBook(state.id);
				check();
				const result = bill(book, data, state, admin, now());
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
					return result;
				if (data.preview) return { receipt: result.receipt };
				await writeBook(result, check, book);
				check();
				return {
					receipt: result.receipt,
					quote: result.quote,
					customer: result.customer,
					giftCard: result.giftCard,
					layaway: result.layaway,
					delivery: result.delivery,
					plan: result.plan,
					job: result.job,
					recurring: result.recurring,
					onlineImport: result.onlineImport,
					revision: result.revision,
				};
			}
			if (op === "license") {
				// The renderer talks to the portal (fetch, like FBR
				// digital invoicing) and hands the signed token here;
				// only this op may write license fields, and only after
				// the host verifies the portal signature.
				requireLocal(
					admin?.enabled &&
						effectivePermissions(admin, state.settings)
							.changeSettings,
					"Administrator access required, or the settings permission.",
				);
				const config = settings(state.settings);
				const writeLicense = async (patch) => {
					state.settings = settings(
						{ ...config, ...patch },
						{ ...config, ...patch },
					);
					await persist();
					return view(state, admin);
				};
				if (data.action === "deactivate") {
					// Back to trial/full access (e.g. moving the license
					// to another PC). Server URL and device id stay.
					return writeLicense({
						licenseKey: "",
						licenseToken: "",
						licenseLastVerifiedAt: "",
						licenseRevoked: false,
					});
				}
				if (data.action === "revoked") {
					requireLocal(
						config.licenseToken,
						"No active license to revoke.",
					);
					return writeLicense({ licenseRevoked: true });
				}
				requireLocal(
					verifyLicense,
					licensePublicKey,
					"Licensing is unavailable on this host.",
				);
				const payload = verifyToken(
					data.token,
					verifyLicense,
					licensePublicKey,
				);
				requireLocal(
					payload,
					"The license server response could not be verified. Check the server URL and try again.",
				);
				requireLocal(
					payload.expiry > now(),
					"This subscription has expired. Renew it, then activate again.",
				);
				if (data.action === "activate") {
					const key = optText(data.key, "activation key", 120);
					requireLocal(key, "Enter the activation key.");
					const deviceId =
						optText(data.deviceId, "license device", 80) ||
						config.licenseDeviceId ||
						generate();
					return writeLicense({
						licenseServerUrl: optText(
							data.serverUrl,
							"license server URL",
							300,
						),
						licenseKey: key,
						licenseToken: data.token,
						licenseDeviceId: deviceId,
						licenseLastVerifiedAt: new Date(now()).toISOString(),
						licenseRevoked: false,
					});
				}
				if (data.action === "refresh") {
					requireLocal(
						config.licenseToken,
						"Activate a license first.",
					);
					return writeLicense({
						licenseToken: data.token,
						licenseLastVerifiedAt: new Date(now()).toISOString(),
						licenseRevoked: false,
					});
				}
				throw Error("Standalone: Invalid license action.");
			}
			if (op === "scheduledBackup") {
				// Any unlocked user may run a due backup (it fires
				// after unlock); forcing one is administrator-only.
				requireLocal(admin?.enabled, "Unlock the workspace.");
				requireLocal(
					data.force !== true ||
						effectivePermissions(admin, state.settings).export,
					"Administrator access required, or the export permission.",
				);
				requireLocal(
					scheduledBackup,
					"Scheduled backup unavailable on this host.",
				);
				const config = settings(state.settings);
				requireLocal(
					config.backupFolder,
					"Choose a backup folder first (Settings → Backup & data).",
				);
				if (data.force !== true && !backupDue(config, now()))
					return { skipped: true, ...backupStatus(config, now()) };
				const book = await readBook(state.id);
				check();
				const result = await scheduledBackup({
					dir: config.backupFolder,
					keep: config.backupKeep,
					company: state.id,
					revision: row.revision,
					bookRevision: book.revision,
					payload: {
						version: 1,
						created: now(),
						workspace: row,
						book: { ...book, company: state.id },
					},
				});
				check();
				state.settings = settings(
					{
						...config,
						backupLastAt: new Date(now()).toISOString(),
						backupLastFile: result.path,
						backupLastKind: result.kind,
					},
					{
						...config,
						backupLastAt: new Date(now()).toISOString(),
						backupLastFile: result.path,
						backupLastKind: result.kind,
					},
				);
				await persist();
				return {
					...result,
					...backupStatus(
						state.settings,
						now(),
						result.kind === "portable",
					),
				};
			}
			requireLocal(
				admin?.enabled,
				"Administrator access required. Unlock the workspace.",
			);
			// Advanced permissions: each op below checks its own flag /
			// module. Admin resolves to full access; a cashier without
			// a stored matrix keeps the pre-matrix behaviour (every op
			// here denied, billing/quotations only).
			const perms = effectivePermissions(admin, state.settings);
			const requireAdmin = () =>
				requireLocal(
					admin.role === "admin",
					"Administrator access required.",
				);
			if (op === "erpDisable") {
				requireAdmin();
				await background.disable();
				return background.status();
			}
			if (op === "erpRetry") {
				requireAdmin();
				requireLocal(
					background?.enabled(),
					"Enable background sync first.",
				);
				background.wake(0);
				return { queued: true };
			}
			if (op === "erpStatus") {
				requireAdmin();
				const book = await readBook(state.id);
				check();
				return {
					saved: state.erp || null,
					revision: book.revision,
					background: background?.report(),
				};
			}
			if (op === "erpTrial") {
				requireAdmin();
				return await link.trial(state, data, check);
			}
			if (op === "erpAudit") {
				requireAdmin();
				return await link.audit(state, await readBook(state.id), check);
			}
			if (op === "erpInspect") {
				requireAdmin();
				return await link.inspect(data, state, check);
			}
			if (op === "erpPush") {
				requireAdmin();
				const book = await readBook(state.id);
				check();
				let revision = row.revision;
				if (background?.enabled()) await background.disable();
				check();
				const synced = await link.push(
					data,
					state,
					book,
					revision + book.revision,
					check,
					async () => {
						check();
						await save(revision++, state);
						check();
					},
					writeBook,
				);
				if (data.background === true) {
					requireLocal(background, "Background sync unavailable.");
					try {
						await link.remember(
							{
								company: state.id,
								target: synced.target,
								mapping: synced.mapping,
								automatic: synced.automatic,
								pull: data.pull === true,
							},
							check,
						);
					} catch {
						throw Error(
							"Standalone: Sync finished but background login could not be saved. Sign in again.",
						);
					}
					background.wake();
				}
				return synced;
			}
			if (op === "eraseStore") {
				requireLocal(
					perms.erase,
					"Administrator access required, or the erase permission.",
				);
				requireLocal(eraseAll, "Erase unavailable on this host.");
				requireLocal(
					String(data.companyName || "").trim() ===
						state.settings.company,
					"Type the company name exactly to erase this store.",
				);
				await verifyAdmin(data.pin);
				if (background?.enabled()) await background.disable();
				check();
				await eraseAll(check);
				lock();
				return { erased: true, configured: false, users: [] };
			}
			if (op === "sampleData") {
				requireAdmin();
				const book = await readBook(state.id);
				check();
				const { counts, total, ...next } = seedSampleData(
					book,
					state,
					admin,
					now(),
				);
				await writeBook(next, check, book);
				check();
				return { counts, total };
			}
			if (op === "backup") {
				requireLocal(
					perms.export,
					"Administrator access required, or the export permission.",
				);
				requireLocal(backup, "Backup unavailable on this host.");
				const book = await readBook(state.id);
				check();
				const result = await backup(
					state.id,
					row.revision,
					book.revision,
				);
				check();
				return result;
			}
			if (op === "backupStatus") {
				requireLocal(
					perms.changeSettings,
					"Administrator access required, or the settings permission.",
				);
				return backupStatus(
					settings(state.settings),
					now(),
					hasBackupPassword ? await hasBackupPassword() : false,
				);
			}
			if (op === "chooseBackupFolder") {
				requireLocal(
					perms.changeSettings,
					"Administrator access required, or the settings permission.",
				);
				requireLocal(
					chooseBackupFolder,
					"Folder picker unavailable on this host.",
				);
				const folder = await chooseBackupFolder();
				check();
				if (!folder) return { cancelled: true };
				state.settings = settings(
					{ ...state.settings, backupFolder: folder },
					{ ...state.settings, backupFolder: folder },
				);
				await persist();
				return {
					...view(state, admin),
					backup: backupStatus(
						state.settings,
						now(),
						hasBackupPassword ? await hasBackupPassword() : false,
					),
				};
			}
			if (op === "setBackupPassword") {
				requireLocal(
					perms.changeSettings,
					"Administrator access required, or the settings permission.",
				);
				requireLocal(
					setBackupPassword,
					"Backup password unavailable on this host.",
				);
				// Empty password clears it; otherwise the same rule as
				// the portable recovery password. The host stores it
				// encrypted with the OS key (safeStorage), never in
				// settings or in a portable backup.
				const password = data.password ?? "";
				requireLocal(
					password === "" ||
						(typeof password === "string" &&
							password.trim().length >= 12 &&
							password.length <= 256),
					"Use a backup password of 12–256 characters, or leave blank to clear it.",
				);
				await setBackupPassword(password || null);
				check();
				return backupStatus(
					settings(state.settings),
					now(),
					password !== "",
				);
			}
			if (op === "drawer") {
				requireLocal(
					canAccessModule(admin, state.settings, "shift"),
					"Administrator access required, or Shift module access.",
				);
				requireLocal(
					canUseModule(
						licenseState(
							settings(state.settings),
							now(),
							verifyLicense,
							licensePublicKey,
						),
						"shift",
					),
					"Shift is not included in your subscription. See Settings → Subscription.",
				);
				const book = await readBook(state.id);
				check();
				if (!data.action) return drawer(book, state.settings);
				const next = postDrawer(book, data, state, admin, now());
				await writeBook(next, check, book);
				check();
				return drawer(next, state.settings);
			}
			if (op === "records") {
				if (data.rows) {
					requireLocal(
						canSaveKind(admin, state.settings, data.kind),
						"Administrator access required to save " +
							String(data.kind || "records") +
							".",
					);
					// Entitlement gating by kind -> module. Reading the
					// book stays open (dashboard/overview are core and
					// data is never held hostage); only writes gate.
					requireLocal(
						canSaveKindLicensed(
							licenseState(
								settings(state.settings),
								now(),
								verifyLicense,
								licensePublicKey,
							),
							data.kind,
						),
						String(data.kind || "Records") +
							" is not included in your subscription. See Settings → Subscription.",
					);
				} else
					requireLocal(
						canReadBook(admin, state.settings),
						"Administrator access required to open records.",
					);
				const book = await readBook(state.id);
				check();
				if (!data.rows) return book;
				requireLocal(
					data.revision === book.revision,
					"Refresh the register before saving.",
				);
				const next = applyRows(book, data, state, admin, now());
				if (!data.preview) await writeBook(next, check);
				check();
				return next;
			}
			if (op === "settings") {
				requireLocal(
					perms.changeSettings,
					"Administrator access required, or the settings permission.",
				);
				const config = settings(data.settings, state.settings);
				if (readBook && config.cash !== state.settings.cash)
					requireLocal(
						!drawer(await readBook(state.id), state.settings)
							.active,
						"Close the register shift before changing cash method.",
					);
				if (
					readBook &&
					(config.currency !== state.settings.currency ||
						config.precision !== state.settings.precision ||
						config.warehouse !== state.settings.warehouse)
				) {
					requireLocal(
						!(await readBook(state.id)).entries.length,
						"Currency, precision and warehouse are fixed after the first record.",
					);
				}
				state.settings = config;
			} else if (op === "add") {
				requireLocal(
					perms.manageStaff,
					"Administrator access required, or the staff permission.",
				);
				state.users.push(await account("cashier"));
			} else if (op === "enable") {
				requireLocal(
					perms.manageStaff,
					"Administrator access required, or the staff permission.",
				);
				const user = find(data.id);
				requireLocal(
					user?.role === "cashier" &&
						typeof data.enabled === "boolean",
					"Select a cashier.",
				);
				user.enabled = data.enabled;
			} else if (op === "reset") {
				requireLocal(
					perms.manageStaff,
					"Administrator access required, or the staff permission.",
				);
				const user = find(data.id);
				requireLocal(user, "Select a local user.");
				// A non-admin staff manager must not take over the admin.
				requireLocal(
					user.role !== "admin" || admin.role === "admin",
					"Administrator access required.",
				);
				checkPin(data.pin);
				user.pin = await createPin(data.pin);
				user.failures = user.until = 0;
			} else if (op === "permissions") {
				requireLocal(
					perms.manageStaff,
					"Administrator access required, or the staff permission.",
				);
				const user = find(data.id);
				requireLocal(
					user?.role === "cashier",
					"Select a cashier. The administrator always has full access.",
				);
				// A non-admin staff manager cannot widen their own matrix.
				requireLocal(
					admin.role === "admin" || user.id !== admin.id,
					"Ask the administrator to change your own permissions.",
				);
				user.permissions = normalizePermissions(data.permissions);
			} else throw Error("Standalone: Invalid request.");
			await persist();
			return view(state, admin);
		} finally {
			busy = false;
		}
	}
	return { run, lock };
}
