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
		[".backup", 2],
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
