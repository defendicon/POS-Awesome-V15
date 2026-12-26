import { bill, drawer, postDrawer } from "./billing.mjs";
import { applyRows } from "./records.mjs";
// Host-independent local identity and settings. The host owns storage and PIN derivation.
function requireLocal(condition, message) {
	if (!condition) throw Error("Standalone: " + message);
}
function label(input, field) {
	const value = typeof input === "string" ? input.trim() : "";
	requireLocal(value && value.length <= 80 && !/\p{Cc}/u.test(value), "Check " + field + ".");
	return value;
}
function settings(input) {
	const currency = label(input?.currency, "currency").toUpperCase();
	requireLocal(/^[A-Z]{3}$/.test(currency), "Enter a three-letter currency code.");
	requireLocal(
		Number.isInteger(input.precision) && input.precision >= 0 && input.precision <= 4,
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
	requireLocal(cash.toLowerCase() !== bank.toLowerCase(), "Payment methods must be different.");
	return {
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
	requireLocal(typeof pin === "string" && /^\d{6,12}$/.test(pin), "Enter a PIN of 6 to 12 digits.");
}
const identity = ({ id, name, role, enabled }) => ({ id, name, role, enabled });

export function standalone({
	load,
	save,
	readBook,
	writeBook,
	backup,
	createPin,
	verifyPin,
	generate,
	now = Date.now,
}) {
	let active,
		busy = false,
		epoch = 0;
	function lock() {
		epoch++;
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
					state?.version === 1 && state.users?.some((u) => u.role === "admin" && u.enabled),
					"Storage needs recovery. Keep your database.",
				);
			const status = () => ({
				configured: !!state,
				local: state?.local === true,
				users: state?.users.filter((u) => u.enabled).map(identity) ?? [],
			});
			if (op === "status") return status();
			if (op === "erp" || op === "local") {
				lock();
				if (state && state.local !== (op === "local"))
					await save(row.revision, { ...state, local: op === "local" });
				return { ...status(), local: op === "local" };
			}
			const account = async (role) => {
				const name = label(data.name, "user name");
				requireLocal(
					!state?.users.some((u) => u.name.toLowerCase() === name.toLowerCase()),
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
				settings: company.settings,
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
				requireLocal(!active && user?.enabled, "Select an enabled user.");
				requireLocal(user.until <= now(), "Too many attempts. Try again in a minute.");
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
			if (op === "billing") {
				requireLocal(admin?.enabled, "Unlock the workspace.");
				const book = await readBook(state.id);
				check();
				const result = bill(book, data, state, admin, now());
				if (!data.sale && !data.refund) return result;
				if (data.preview) return { receipt: result.entries.at(-1) };
				await writeBook(result, check);
				check();
				return { receipt: result.entries.at(-1), revision: result.revision };
			}
			requireLocal(admin?.enabled && admin.role === "admin", "Administrator access required.");
			if (op === "backup") {
				requireLocal(backup, "Backup unavailable on this host.");
				const book = await readBook(state.id);
				check();
				const result = await backup(state.id, row.revision, book.revision);
				check();
				return result;
			}
			if (op === "drawer") {
				const book = await readBook(state.id);
				check();
				if (!data.action) return drawer(book, state.settings);
				const next = postDrawer(book, data, state, admin, now());
				await writeBook(next, check);
				check();
				return drawer(next, state.settings);
			}
			if (op === "records") {
				const book = await readBook(state.id);
				check();
				if (!data.rows) return book;
				requireLocal(data.revision === book.revision, "Refresh the register before saving.");
				const next = applyRows(book, data, state, admin, now());
				if (!data.preview) await writeBook(next, check);
				check();
				return next;
			}
			if (op === "settings") {
				const config = settings(data.settings);
				if (readBook && config.cash !== state.settings.cash)
					requireLocal(
						!drawer(await readBook(state.id), state.settings).active,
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
					user?.role === "cashier" && typeof data.enabled === "boolean",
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
