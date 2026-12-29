import { erpLink } from "./erpLink.mjs";
import { summary, bill, drawer, postDrawer } from "./billing.mjs";
import { inventory, columns, applyRows } from "./records.mjs";
import { seedSampleData } from "./sampleData.mjs";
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
function settings(input) {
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
	const labelSize = optText(input.labelSize, "label size", 12, "50x30");
	requireLocal(
		["38x25", "50x30", "A4"].includes(labelSize),
		"Check label size.",
	);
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
	};
}
function checkPin(pin) {
	requireLocal(
		typeof pin === "string" && /^\d{6,12}$/.test(pin),
		"Enter a PIN of 6 to 12 digits.",
	);
}
const identity = ({ id, name, role, enabled }) => ({ id, name, role, enabled });

export function standalone({
	background,
	connectERP,
	load,
	save,
	readBook,
	writeBook,
	backup,
	exportPortable,
	importPortable,
	confirmRestore,
	restoreEmpty,
	eraseAll,
	createPin,
	verifyPin,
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
									u.role === "admin",
							),
						"Administrator access required.",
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
				account: identity(user),
				// Fill customization defaults for workspaces created before them.
				settings: settings(company.settings),
				companyId: company.id,
				users: user.role === "admin" ? company.users.map(identity) : [],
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
				return view(state, user);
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
					!data.quoteStatus
				)
					return result;
				if (data.preview) return { receipt: result.entries.at(-1) };
				await writeBook(result, check, book);
				check();
				return {
					receipt: result.entries.at(-1),
					quote: result.quote,
					revision: result.revision,
				};
			}
			requireLocal(
				admin?.enabled && admin.role === "admin",
				"Administrator access required.",
			);
			if (op === "erpDisable") {
				await background.disable();
				return background.status();
			}
			if (op === "erpRetry") {
				requireLocal(
					background?.enabled(),
					"Enable background sync first.",
				);
				background.wake(0);
				return { queued: true };
			}
			if (op === "erpStatus") {
				const book = await readBook(state.id);
				check();
				return {
					saved: state.erp || null,
					revision: book.revision,
					background: background?.report(),
				};
			}
			if (op === "erpTrial") return await link.trial(state, data, check);
			if (op === "erpAudit")
				return await link.audit(state, await readBook(state.id), check);
			if (op === "erpInspect")
				return await link.inspect(data, state, check);
			if (op === "erpPush") {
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
			if (op === "drawer") {
				const book = await readBook(state.id);
				check();
				if (!data.action) return drawer(book, state.settings);
				const next = postDrawer(book, data, state, admin, now());
				await writeBook(next, check, book);
				check();
				return drawer(next, state.settings);
			}
			if (op === "records") {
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
				const config = settings(data.settings);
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
				state.users.push(await account("cashier"));
			} else if (op === "enable") {
				const user = find(data.id);
				requireLocal(
					user?.role === "cashier" &&
						typeof data.enabled === "boolean",
					"Select a cashier.",
				);
				user.enabled = data.enabled;
			} else if (op === "reset") {
				const user = find(data.id);
				requireLocal(user, "Select a local user.");
				checkPin(data.pin);
				user.pin = await createPin(data.pin);
				user.failures = user.until = 0;
			} else throw Error("Standalone: Invalid request.");
			await persist();
			return view(state, admin);
		} finally {
			busy = false;
		}
	}
	return { run, lock };
}
