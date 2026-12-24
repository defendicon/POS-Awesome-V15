const { createHash } = require("node:crypto");
const digest = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const { Worker } = require("node:worker_threads");
const { join } = require("node:path");
function vault(file, safeStorage, delivery = () => {}) {
	const worker = new Worker(join(__dirname, "snapshotWorker.cjs"), {
		workerData: file,
	});
	const pending = new Map();
	let next = 0,
		dead = false;
	worker.on("message", ({ id, result, error }) => {
		const handler = pending.get(id);
		pending.delete(id);
		if (error) handler.reject(Error("SQLite operation failed: " + error));
		else handler.resolve(result);
	});
	const stop = () => {
		dead = true;
		for (const handler of pending.values())
			handler.reject(Error("Restart the terminal to reopen SQLite."));
		pending.clear();
	};
	worker.on("exit", stop);
	worker.on("error", stop);
	const run = (method, ...args) =>
		new Promise((resolve, reject) => {
			if (dead)
				throw Error(
					"SQLite unavailable. Preserve existing data and check backups.",
				);
			const id = ++next;
			pending.set(id, { resolve, reject });
			worker.postMessage({ id, method, args });
		});
	const seal = async (tag, data) =>
		safeStorage.encryptStringAsync(JSON.stringify({ tag, data }));
	const open = async (tag, cipher) => {
		const payload = JSON.parse(
			(await safeStorage.decryptStringAsync(Buffer.from(cipher))).result,
		);
		if (payload.tag !== tag)
			throw Error("Terminal data mismatch. Prepare again.");
		return payload.data;
	};
	// Only objects read from authenticated page directories can reuse a
	// ciphertext reference. Remote fields never provide storage references.
	const references = new WeakMap();
	async function readPage(id, resource, index, compact) {
		const page = await open(
			[id, resource, index].join("/"),
			await run("page", id, resource, index),
		);
		if (!page.refs) return page;
		await unlockCatalog();
		const { refs, directory, ...metadata } = page;
		if (compact && directory) {
			if (directory.length !== refs.length) throw Error("Invalid catalog directory");
			directory.forEach((row,i) => references.set(row, {resource,ref:refs[i]}));
			return { ...metadata, rows: directory };
		}
		return { ...metadata, rows: await run("readRows", id, refs) };
	}
	let unlocking;
	async function unlockCatalog() {
		if (!unlocking)
			unlocking = (async () => {
				let cipher = await run("secret");
				if (!cipher)
					cipher = await run(
						"secret",
						await seal(
							"catalog-v3",
							require("node:crypto")
								.randomBytes(32)
								.toString("base64"),
						),
					);
				const secret = Buffer.from(
					await open("catalog-v3", cipher),
					"base64",
				);
				if (secret.length !== 32) throw Error("Invalid catalog key");
				await run("unlockCatalog", secret);
			})().catch((error) => {
				unlocking = null;
				throw error;
			});
		await unlocking;
	}
	return {
		balances: {
			async load(key) {
				const ref=digest(key);
				const cipher=await run("getBalance",ref);
				return cipher ? open("balance/"+ref,cipher) : null;
			},
			async save(key,row){
				const ref=digest(key);
				await run("setBalance",ref,await seal("balance/"+ref,row));
			},
		},
		customers: {
			async list() {
				return Promise.all((await run("customerRequests")).map(async ({id,cipher}) =>
					({id,...await open("customer/"+id,cipher)})));
			},
			async save(id,row) {
				await run("saveCustomer",id,await seal("customer/"+id,row));
			},
			finish: id => run("finishCustomer",id),
		},
		history: {
			async load() {
				const cipher = await run("readHistory");
				return cipher ? open("sync-history/v1", cipher) : null;
			},
			async save(data) {
				await run("writeHistory", await seal("sync-history/v1", data));
			},
		},
		async inventory() {
			const { pending, carts, revision, record } = await run("inventory");
			let drafts = 0,
				activeShifts = 0,
				reports = 0,
				openCarts = 0;
			for (const row of carts) {
				const cart = await open("cart/" + row.scope, row.cipher);
				if (!Array.isArray(cart.lines))
					throw Error("Invalid saved cart");
				if (cart.lines.length) {
					drafts++;
					openCarts++;
				}
				reports += cart.shifts?.pending?.length || 0;
				if (cart.shifts?.active || cart.exchange) activeShifts++;
				if (cart.shifts?.active || cart.shifts?.pending?.length)
					drafts++;
				if (cart.parked !== undefined) {
					if (
						!Array.isArray(cart.parked) ||
						cart.parked.some(
							(d) =>
								!d?.id ||
								!Array.isArray(d.lines) ||
								!d.lines.length,
						)
					)
						throw Error("Invalid parked cart");
					drafts += cart.parked.length;
					openCarts += cart.parked.length;
				}
			}
			const assignment = record ? await open("handover", record) : null;
			return { pending, drafts, openCarts, activeShifts, reports, revision, assignment };
		},
		async mark(revision, assignment) {
			await run("mark", revision, await seal("handover", assignment));
		},
		backup: () => run("backup"),
		async begin(id) {
			if (!(await safeStorage.isAsyncEncryptionAvailable()))
				throw Error("Windows protected storage is unavailable.");
			await unlockCatalog();
			await run("begin", id);
		},
		async stage(id, page) {
			const { rows, ...indexData } = page;
			const { resource, page: index } = indexData;
			const refs = rows.map(row => {
				const entry = references.get(row);
				return entry?.resource === resource ? entry.ref : null;
			});
			indexData.refs = await run("indexRows", id, resource,
				rows.map((row,i) => refs[i] ? null : row), refs);
			const fields = {
				items: ["item_code", "item_group"],
				customers: ["name", "customer_name", "mobile_no", "default_price_list", "customer_group"],
				prices: ["name", "item_code", "price_list", "price_list_rate", "supplier", "customer", "selling"],
				stock: ["item_code", "warehouse", "actual_qty"],
			}[resource];
			if (fields) {
				indexData.directory = rows.map(row => Object.fromEntries(
					fields.filter(key => Object.hasOwn(row,key)).map(key => [key,row[key]]),
				));
				rows.forEach((row,i) => references.set(row,{resource,ref:indexData.refs[i]}));
			}
			await run(
				"stage",
				id,
				resource,
				index,
				await seal([id, resource, index].join("/"), indexData),
			);
		},
		async publishLocked(id, meta, guard, from, revision) {
			// Guard ciphertext is authenticated against its catalog generation.
			await run("publish", id, await seal(id,meta),meta.pages,{
				from,revision,guard:await seal(id+"/guard",guard)
			});
		},
		async publish(id, meta) {
			await run("publish", id, await seal(id, meta), meta.pages);
		},
		async active() {
			const { generation: id, manifest, guard } = await run("active");
			if (!id) return null;
			return {
				id,
				meta: await open(id, manifest),
				guard: guard ? await open(id + "/guard", guard) : {},
			};
		},
		async guard(id, value) {
			await run("guard", id, await seal(id + "/guard", value));
		},
		page: (id, resource, index) => readPage(id, resource, index, false),
		projectedPage: (id, resource, index) => readPage(id, resource, index, true),
		async hydrate(id, rows) {
			const missing = rows.filter(row => references.has(row));
			if (!missing.length) return rows;
			const refs = missing.map(row => references.get(row).ref);
			const full = await run("readRows", id, refs);
			let i = 0;
			return rows.map(row => references.has(row) ? full[i++] : row);
		},
		async register(id, scope, warehouse) {
			const args = [id, digest(scope), digest(warehouse)];
			const { cart, sales, revision } = await run("readSales", ...args);
			const saved = [];
			const originals = new Map();
			for (const row of sales) {
				const value = await open(
					[args[2], row.scope, row.id].join("/"),
					row.cipher,
				);
				if (row.id !== value.invoice.posa_client_request_id)
					throw Error("Invalid sale identity");
				if (row.scope === args[1]) originals.set(row.id, value);
				saved.push({
					expires: row.expires,
					...value,
					own: row.scope === args[1],
					attempts: row.attempts,
				});
			}
			return {
				revision,
				cart: cart ? await open("cart/" + args[1], cart) : null,
				sales: saved,
				claim: (request, attempts, token, now) =>
					run("claim", ...args, request, attempts, token, now),
				async finish(request, token, journal) {
					const original = originals.get(request);
					if (!original) throw Error("Invalid sale scope");
					const updated = { ...original, journal };
					if (journal.state === "submitted") {
						updated.invoice = { ...original.invoice };
						delete updated.invoice._posa_offline_cashier_token;
						if (original.exchangeRequest) {
							if (!journal.completed)
								throw Error("Missing exchange acknowledgement");
							updated.exchange = journal.completed;
							delete updated.exchangeRequest;
						}
					}
					const cipher = await seal(
						[args[2], args[1], request].join("/"),
						updated,
					);
					await run(
						"finish",
						...args,
						request,
						token,
						journal.state === "submitted",
						cipher,
					);
					delivery(journal.state);
				},
				async change(draft, request, sale, check) {
					const cipher = draft
						? await seal("cart/" + args[1], draft)
						: null;
					const invoice = sale
						? await seal(
								[args[2], args[1], request].join("/"),
								sale,
							)
						: null;
					check();
					await run(
						"change",
						...args,
						revision,
						cipher,
						request,
						invoice,
						sale?.returnOf,
						Boolean(
							sale?.exchange &&
								sale.journal?.state === "submitted",
						),
					);
				},
			};
		},
		close: () => worker.terminate(),
	};
}
module.exports = { vault };
