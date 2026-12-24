const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
	os = require("node:os"),
	path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { install } = require("../cutover.cjs");
const { snapshots } = require("../snapshots.cjs");
const {
	compatible,
	transfer,
	validatePreflight,
} = require("../../frontend/src/offline/terminal/handover.mjs");
const context = {
	site: "https://test.invalid",
	opening: "S",
	user: "t",
	profile: { name: "Shop", company: "C", warehouse: "W" },
};
function temporary(t) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-upgrade-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "terminal.sqlite");
}
test("migration preserves v1 and creates a verified snapshot including pending work", (t) => {
	const file = temporary(t);
	let db = snapshots(file);
	db.begin("g");
	db.stage("g", "stock", 0, Buffer.from("p"));
	db.publish("g", Buffer.from("m"), { stock: 1 });
	db.change("g", "scope", "W", 0, Buffer.from("cart"));
	db.change("g", "scope", "W", 1, null, "request", Buffer.from("sale"));
	db.close();
	const old = new DatabaseSync(file);
	old.exec("DROP TABLE handover; PRAGMA user_version=1");
	old.close();
	db = install(file, snapshots);
	assert.equal(db.inventory().pending, 1);
	assert.ok(db.backup().bytes);
	db.close();
	for (const [suffix, v] of [
		[".v1", 1],
		[".backup", 6],
	]) {
		const copy = new DatabaseSync(file + suffix, { readOnly: true });
		assert.equal(copy.prepare("PRAGMA user_version").get().user_version, v);
		assert.equal(copy.prepare("SELECT count(*) n FROM sales").get().n, 1);
		copy.close();
	}
	fs.renameSync(file, file + ".lost");
	assert.throws(() => install(file, snapshots), /Missing/);
	assert.equal(fs.existsSync(file), false);
});
test("newer or unreadable stores never reset", (t) => {
	const file = temporary(t);
	const db = new DatabaseSync(file);
	db.exec("PRAGMA user_version=99");
	db.close();
	assert.throws(() => install(file, snapshots), /Unsupported/);
	fs.writeFileSync(file, "unreadable");
	assert.throws(() => install(file, snapshots));
	assert.equal(fs.readFileSync(file, "utf8"), "unreadable");
});
test("missing evidence, active carts, any queued work and cross-scope replacement are blocked", () => {
	const report = {
		hasCart: false,
		savedCarts: 0,
		pendingInvoices: 0,
		pendingOtherWrites: 0,
		submissionIntents: 0,
	};
	validatePreflight(report);
	for (const key in report)
		assert.throws(() => validatePreflight({ ...report, [key]: 1 }));
	for (const bad of [undefined, null, {}, { ...report, hasCart: null }])
		assert.throws(() => validatePreflight(bad));
	for (const field of ["user", "site", "opening"])
		assert.throws(() =>
			compatible({ pending: 1 }, context, {
				...context,
				[field]: "other",
			}),
		);
	assert.throws(() =>
		compatible({ drafts: 1 }, context, {
			...context,
			profile: { ...context.profile, company: "D" },
		}),
	);
});
test("no activation without old origin, retries preserve credentials, rollback blocks after a sale", async () => {
	const inventory = { pending: 0, drafts: 0, revision: 0 };
	const store = {
		inventory: () => inventory,
		backup: () => ({ bytes: 100 }),
		mark: (revision, record) => {
			assert.equal(revision, inventory.revision++);
			inventory.assignment = record;
		},
	};
	const remote = {
		user: "t",
		profile: "Shop",
		opening: "S",
		state: "Web",
		marker: "token",
		csrf_token: "csrf",
	};
	let lost = true;
	const keys = [];
	const args = {
		context,
		store,
		check: () => {},
		generate: () => crypto.randomUUID(),
		now: () => 1,
		activate: true,
		call: (op, data) => {
			if (op === "handover") return remote;
			keys.push(data.terminal);
			remote.state = data.action === "activate" ? "Native" : "Web";
			if (lost) {
				lost = false;
				throw Error("lost");
			}
			return remote;
		},
	};
	await assert.rejects(transfer(args), /Safe Refresh/);
	remote.state = "Ready";
	await assert.rejects(transfer(args), /lost/);
	assert.equal(inventory.assignment.state, "arming");
	await transfer(args);
	assert.equal(inventory.assignment.state, "native");
	assert.equal(keys[0], keys[1]);
	args.activate = false;
	inventory.pending = 1;
	await assert.rejects(transfer(args), /reconcile/);
	inventory.pending = 0;
	inventory.drafts = 1;
	await assert.rejects(transfer(args), /reconcile/);
	inventory.drafts = 0;
	await transfer(args);
	assert.equal(inventory.assignment.state, "web");
	assert.equal(inventory.assignment.terminal, "");
});

test("encrypted catalog reuses rows across pages, rolls back and prunes removed records", async (t) => {
	let store, read;
	t.after(async () => {
		read?.close();
		await store?.close();
	});
	const file = temporary(t);
	const { vault } = require("../vault.cjs");
	const storage = {
		isAsyncEncryptionAvailable: async () => true,
		encryptStringAsync: async (text) => Buffer.from(text),
		decryptStringAsync: async (buf) => ({ result: buf.toString() }),
	};
	store = vault(file, storage);
	read = new DatabaseSync(file);
	const a = { name: "Private A" },
		b = { name: "Private B" },
		c = { name: "Private C" };
	const save = async (id, rows) => {
		await store.begin(id);
		for (const [page, row] of rows.entries())
			await store.stage(id, { resource: "items", page, rows: [row] });
		await store.publish(id, { pages: { items: rows.length } });
	};
	await save("old", [a, b]);
	const contents = () =>
		read
			.prepare(
				"SELECT hex(cipher) AS blob FROM catalog_rows ORDER BY ref",
			)
			.all()
			.map((r) => r.blob);
	const first = contents();
	assert.equal(first.length, 2);
	assert.ok(
		first.every((hex) => !Buffer.from(hex, "hex").includes("Private")),
	);
	read.exec(
		"CREATE TABLE audit(op TEXT); CREATE TRIGGER count_insert AFTER INSERT ON catalog_rows BEGIN INSERT INTO audit VALUES('insert'); END; CREATE TRIGGER count_delete AFTER DELETE ON catalog_rows BEGIN INSERT INTO audit VALUES('delete'); END;",
	);
	await save("same", [b, a]);
	assert.deepEqual(contents(), first);
	assert.equal(read.prepare("SELECT COUNT(*) n FROM audit").get().n, 0);
	await store.begin("failed");
	await store.stage("failed", { resource: "items", page: 0, rows: [c] });
	await assert.rejects(store.publish("failed", { pages: { items: 2 } }));
	await store.close();
	store = vault(file, storage);
	assert.deepEqual((await store.page("same", "items", 1)).rows, [a]);
	await save("next", [c, a]);
	assert.equal(contents().filter((x) => first.includes(x)).length, 1);
	assert.equal(read.prepare("SELECT COUNT(*) n FROM audit").get().n, 2);
	assert.deepEqual((await store.page("next", "items", 0)).rows, [c]);
	read.exec("UPDATE catalog_rows SET cipher=zeroblob(50)");
	await assert.rejects(store.page("next", "items", 0));
});

test("v2 catalog remains readable before first v3 refresh and gets a verified backup", async (t) => {
	let store;
	t.after(async () => {
		await store?.close();
	});
	const file = temporary(t);
	const original = snapshots(file);
	original.begin("legacy");
	const page = {
		resource: "items",
		page: 0,
		rows: [{ name: "legacy item" }],
	};
	original.stage(
		"legacy",
		"items",
		0,
		Buffer.from(JSON.stringify({ tag: "legacy/items/0", data: page })),
	);
	original.publish("legacy", Buffer.from("m"), { items: 1 });
	original.close();
	const db = new DatabaseSync(file);
	db.exec(
		"DROP TABLE catalog_rows;DROP TABLE catalog_secret;PRAGMA user_version=2",
	);
	db.close();
	store = require("../vault.cjs").vault(file, {
		decryptStringAsync: async (b) => ({ result: b.toString() }),
	});
	assert.deepEqual(await store.page("legacy", "items", 0), page);
	const copy = new DatabaseSync(file + ".v2", { readOnly: true });
	try {
		assert.equal(copy.prepare("PRAGMA user_version").get().user_version, 2);
		assert.equal(copy.prepare("SELECT count(*) n FROM pages").get().n, 1);
	} finally {
		copy.close();
	}
});

test("independent registers survive response loss, preserve device identity and guard pending work", async () => {
	const inventory = { pending: 0, drafts: 0, revision: 0 };
	const store = {
		inventory: () => inventory,
		backup: () => ({ bytes: 100 }),
		mark: (revision, record) => {
			assert.equal(revision, inventory.revision++);
			inventory.assignment = record;
		},
	};
	const remote = { user: "t", profile: "Shop", opening: "S", state: "Web", csrf_token: "csrf" };
	let lost = true;
	const args = {
		context: { ...context, independent: true }, store,
		check: () => {}, generate: () => crypto.randomUUID(), now: Date.now, activate: true,
		call: (op, data, csrf) => {
			if (op === "handover") {
				if (data) assert.deepEqual(data, { register: inventory.assignment.marker });
				return remote;
			}
			assert.equal(csrf, "csrf");
			assert.equal(data.action, args.activate ? "register" : "finish");
			assert.notEqual(data.terminal, data.report.device);
			remote.marker = data.marker;
			remote.state = args.activate ? "Native" : "Finished";
			if (lost) {
				lost = false;
				throw Error("lost");
			}
			return { ...remote, state: args.activate ? "Native" : "Web" };
		},
	};
	await assert.rejects(transfer(args), /lost/);
	const first = inventory.assignment;
	await transfer(args);
	assert.equal(inventory.assignment.terminal, first.terminal);
	assert.equal(inventory.assignment.marker, first.marker);
	inventory.pending = 1;
	await transfer(args);
	args.activate = false;
	await assert.rejects(transfer(args), /pending/);
	inventory.pending = 0;
	inventory.drafts = 1;
	await assert.rejects(transfer(args), /shifts/);
	inventory.drafts = 0;
	lost = true;
	await assert.rejects(transfer(args), /lost/);
	await transfer(args);
	assert.equal(inventory.assignment.terminal, "");
	remote.state = "Web";
	args.activate = true;
	await transfer(args);
	assert.equal(inventory.assignment.device, first.device);
	assert.notEqual(inventory.assignment.marker, first.marker);
	assert.notEqual(inventory.assignment.terminal, first.terminal);
});

test("v3 upgrade persists protected diagnostics across restart and backup", async (t) => {
	const { vault } = require("../vault.cjs");
	const { syncMonitor } = require("../../frontend/src/offline/terminal/syncStatus.mjs");
	const file = temporary(t);
	snapshots(file).close();
	const raw = new DatabaseSync(file);
	raw.exec("DROP TABLE sync_history; PRAGMA user_version=3");
	raw.close();
	const safe = {
		encryptStringAsync: async s => Buffer.from(s).reverse(),
		decryptStringAsync: async buf => ({result:Buffer.from(buf).reverse().toString()}),
	};
	let store = vault(file, safe);
	try {
		const monitor = syncMonitor(() => {}, () => 123, store.history);
		monitor.delivery("submitted");
		await assert.rejects(monitor.track("refresh",async () => { throw Error("HTTP 503 secret"); }));
		await store.close();
		store = vault(file, safe);
		const state = await syncMonitor(() => {}, Date.now, store.history).snapshot(store);
		assert.equal(state.lastInvoice,123);
		assert.equal(state.errors.length,0);
		assert.match(state.history[0].message,/unavailable/);
		assert.doesNotMatch(JSON.stringify(state),/secret/);
		assert.ok(fs.existsSync(file + ".v3"));
	} finally {
		await store.close();
	}
	const db = install(file, snapshots);
	db.backup();
	db.close();
	const backup = new DatabaseSync(file + ".backup",{readOnly:true});
	const row = backup.prepare("SELECT cipher FROM sync_history").get();
	backup.close();
	assert.ok(row.cipher.length);
	assert.ok(!Buffer.from(row.cipher).includes("unavailable"));
});

test("recovery needs a verified empty register and a matching server scope", async () => {
	const { needsRecovery, scopeOf } = require("../../frontend/src/offline/terminal/handover.mjs");
	const target = { ...context, independent: true };
	const old = { state: "native", scope: scopeOf(target), independent: true, marker: "old" };
	const inv = { assignment: old, pending: 0, drafts: 0, activeShifts: 0, reports: 0, openCarts: 0 };
	const remote = { user: "t", profile: "Shop", opening: "S", state: "Web", csrf_token: "csrf" };
	const eligible = (local = {}, server = {}) => needsRecovery(target, { ...inv, ...local }, { ...remote, ...server });
	assert.equal(eligible(), true);
	assert.equal(eligible({}, { state: "Native", marker: "old" }), false);
	for (const state of ["Retired", "Finished"])
		assert.ok(eligible({}, { state, marker: "old" }));
	for (const field of ["pending", "drafts", "activeShifts", "reports", "openCarts"]) {
		assert.throws(() => eligible({ [field]: 1 }), /Reconcile/);
		assert.throws(() => eligible({ [field]: undefined }), /Reconcile/);
	}
	for (const field of [{ start: {} }, { queue: [{}] }])
		assert.throws(() => eligible({ assignment: { ...old, ...field } }), /Reconcile/);
	for (const field of [{ dedicated: true }, { local: true }, { scope: "other" }, { state: "releasing" }])
		assert.equal(eligible({ assignment: { ...old, ...field } }), false);
	for (const server of [{ state: "Ready" }, { state: "Native", marker: "other" },
		{ state: "Retired", marker: "other" }, { user: "other" }, { profile: "other" },
		{ opening: "other" }, { csrf_token: "" }])
		assert.throws(() => eligible({}, server), /Handover/);
});

test("fresh register keeps device and retries lost confirmation without a second session", async () => {
	const { recoverRegister, scopeOf } = require("../../frontend/src/offline/terminal/handover.mjs");
	const target = { ...context, independent: true };
	const old = { state: "native", scope: scopeOf(target), independent: true, marker: "old", terminal: "secret", device: "pc" };
	const inv = { assignment: old, revision: 1, pending: 0, drafts: 0, activeShifts: 0, reports: 0, openCarts: 0 };
	const server = { user: "t", profile: "Shop", opening: "S", state: "Web", csrf_token: "csrf" };
	let backups = 0;
	const requests = [];
	const args = {
		context: target, check: () => {}, generate: () => crypto.randomUUID(), now: Date.now,
		store: {
			backup: () => ({ bytes: ++backups }),
			mark: (revision, assignment) => {
				assert.equal(revision, inv.revision++);
				inv.assignment = assignment;
			},
		},
		call: (op, data, csrf) => {
			if (op === "handover") return server;
			assert.equal(op, "changeWriter");
			assert.equal(csrf, "csrf");
			assert.equal(inv.assignment.state, "arming");
			requests.push(data);
			server.state = "Native";
			server.marker = data.marker;
			if (requests.length === 1) throw Error("lost response");
			return server;
		},
	};
	await assert.rejects(recoverRegister(args, inv, server), /lost response/);
	assert.equal(inv.assignment.recovering, true);
	assert.ok(await recoverRegister(args, inv, server));
	assert.deepEqual(requests[0], requests[1]);
	assert.equal(backups, 1);
	assert.equal(inv.assignment.device, old.device);
	assert.notEqual(inv.assignment.marker, old.marker);
	assert.notEqual(inv.assignment.terminal, old.terminal);
	assert.equal(inv.assignment.state, "native");
	assert.equal(await recoverRegister(args, inv, server), false);
});

test("encrypted directories load selected rows and carry unchanged rows through a committed refresh", async t => {
	const { vault } = require("../vault.cjs");
	const { catalogIndex } = require("../../frontend/src/offline/terminal/catalogIndex.mjs");
	const file = temporary(t);
	const storage = {
		isAsyncEncryptionAvailable: async () => true,
		encryptStringAsync: async s => Buffer.from(s).reverse(),
		decryptStringAsync: async buf => ({result:Buffer.from(buf).reverse().toString()}),
	};
	let store = vault(file, storage);
	const meta = {pages:{items:1}};
	const items = [
		{item_code:"A",item_group:"Same",barcodes:["001"]},
		{item_code:"B",item_group:"Old",barcodes:["002"]},
		{item_code:"C",item_group:"Deleted",barcodes:["003"]},
	];
	const page = rows => ({resource:"items",page:0,rows});
	try {
		await store.begin("before");
		await store.stage("before",page(items));
		await store.publish("before",meta);
		await store.close();
		store = vault(file,storage);
		let reads = 0;
		const loaded = [];
		const index = catalogIndex({
			projectedPage: (...args) => { reads++; return store.projectedPage(...args); },
			hydrate: (id,rows) => {
				loaded.push(...rows.map(row=>row.item_code));
				return store.hydrate(id,rows);
			},
		});
		const check = () => {};
		const select = (id,keys) => index.select({id,meta},"items",keys,check);
		const original = await index.previous("before","items",0,check);
		assert.equal(original.rows[0].barcodes,undefined);
		assert.deepEqual((await select("before",["A"])).rows,[items[0]]);
		assert.deepEqual(loaded,["A"]);
		const edited = {...items[1],item_group:"New",barcodes:["004"]};
		const inserted = {item_code:"D",item_group:"New",barcodes:["005"]};
		const next = page([edited,original.rows[0],inserted]);
		await store.begin("after");
		await store.stage("after",next);
		assert.deepEqual((await select("before",["B"])).rows,[items[1]]);
		await store.publish("after",meta);
		index.publish("before","after",new Map([["items",[next]]]));
		const result = await select("after",["A","B","C","D"]);
		assert.deepEqual(result.rows,[edited,items[0],inserted]);
		assert.deepEqual([...result.groups].sort(),["New","Same"]);
		assert.equal(reads,1);
		assert.deepEqual(loaded,["A","B","B","D"]);
		assert.deepEqual((await store.page("after","items",0)).rows,result.rows);
	} finally {
		await store.close();
	}
});

test("customer request survives restart, foreign cashier and a lost reply",async t=>{
 const {customerRequest}=require("../../frontend/src/offline/terminal/customerQueue.mjs");
 const file=temporary(t);
 let db=install(file,snapshots);
 const store={save:(id,row)=>db.saveCustomer(id,Buffer.from(JSON.stringify(row))),list:()=>db.customerRequests().map(r=>({id:r.id,...JSON.parse(Buffer.from(r.cipher))})),finish:id=>db.finishCustomer(id)};
 const req={store,meta:context,cashier:"C",generate:()=>"one",check:()=>{},fields:{customer_name:"C",customer_group:"G",territory:"T",mobile_no:"123",customer_type:"Company"}};
 await customerRequest({...req,operation:"queue"});
 db.close();db=install(file,snapshots);
 assert.equal((await customerRequest({...req,operation:"list",cashier:"B"})).count,0);
 await assert.rejects(customerRequest({...req,operation:"flush",send:async()=>{throw Error("lost")}}));
 assert.equal(store.list().length,1);
 await customerRequest({...req,operation:"flush",send:async fields=>({name:"C",request_id:fields.request_id})});
 assert.equal(store.list().length,0);db.close();
});

test("verified balances survive v5 upgrade, restart and backup and stay scoped to the terminal account", async t => {
	const { vault } = require("../vault.cjs");
	const { availableReward } = require("../../frontend/src/offline/terminal/offlineBalances.mjs");
	const file = temporary(t);
	snapshots(file).close();
	const raw = new DatabaseSync(file);
	raw.exec("DROP TABLE offline_balances; PRAGMA user_version=5");
	raw.close();
	const safe = {
		encryptStringAsync: async s => Buffer.from(s).reverse(),
		decryptStringAsync: async buf => ({result: Buffer.from(buf).reverse().toString()}),
	};
	const meta = {...context, register:"M",rewardBook:{marker:"M",reservation:1,stamp:1},profile:{...context.profile,currency:"PKR"},bootstrap:{checkout:{precision:2}}};
	const args = {meta, fields:{customer:"Alice",code:"TESTCARD"},sales:[],check:()=>{},now:()=>Date.UTC(2026,1,1)};
	let store = vault(file, safe);
	try {
		const online = async () => ({reservation:1,marker:"M",customer:"Alice",currency:"PKR",points:20,balance:30,expiry:"2026-02-02"});
		for (const kind of ["gift","loyalty"]) await availableReward({...args,store,kind,online});
		await store.close();
		store = vault(file, safe);
		assert.ok(fs.existsSync(file + ".v5"));
		assert.equal((await availableReward({...args,store,kind:"gift"})).balance,30);
		assert.equal((await availableReward({...args,store,kind:"loyalty"})).points,20);
		await assert.rejects(availableReward({...args,store,kind:"loyalty",meta:{...meta,user:"other"}}),/online/);
		await assert.rejects(availableReward({...args,store,kind:"gift",now:()=>Date.UTC(2026,1,2)}),/expiry/);
	} finally {
		await store.close();
	}
	const db = install(file, snapshots);
	db.backup();
	db.close();
	const copy = new DatabaseSync(file + ".backup",{readOnly:true});
	const rows = copy.prepare("SELECT ref,cipher FROM offline_balances").all();
	copy.close();
	assert.equal(rows.length,2);
	for (const row of rows) assert.doesNotMatch(row.ref + Buffer.from(row.cipher).toString(),/Alice|TESTCARD/);
});
