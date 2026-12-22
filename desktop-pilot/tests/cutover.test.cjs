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
		[".backup", 3],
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
