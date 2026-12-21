const test = require("node:test");
const assert = require("node:assert/strict");
const { snapshots } = require("../snapshots.cjs");
const fs = require("node:fs"),
	os = require("node:os"),
	path = require("node:path");
test("failed commit retains cart, lost acknowledgement cannot duplicate, cancellation releases reservation", (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checkout-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const file = path.join(dir, "store.sqlite");
	let db = snapshots(file);
	db.begin("g");
	db.stage("g", "items", 0, Buffer.from("p"));
	db.publish("g", Buffer.from("m"), { items: 1 });
	const args = ["g", "scope", "stock"];
	const cart = Buffer.from("draft"),
		sale = Buffer.from("sale");
	db.change(...args, 0, cart);
	for (const fail of ["sale", "cart", "revision"]) {
		db.close();
		db = snapshots(file, (step) => {
			if (step === fail) throw Error("failure");
		});
		assert.throws(() => db.change(...args, 1, null, "id", sale), /failure/);
		assert.equal(db.readSales(...args).revision, 1);
		assert.equal(db.readSales(...args).sales.length, 0);
		assert.equal(
			Buffer.from(db.readSales(...args).cart).toString(),
			"draft",
		);
	}
	db.close();
	db = snapshots(file);
	db.change(...args, 1, null, "id", sale);
	db.close();
	db = snapshots(file);
	assert.throws(() => db.change(...args, 1, null, "id", sale));
	assert.throws(() =>
		db.change(...args, 2, null, "id", Buffer.from("conflict")),
	);
	assert.equal(db.readSales(...args).sales.length, 1);
	assert.equal(db.readSales(...args).cart, null);
	assert.throws(() => db.change("g", "other", "stock", 2, null, "id"));
	assert.throws(() => db.change("old", "scope", "stock", 2, null, "id"));
	db.change(...args, 2, null, "id");
	assert.equal(db.readSales(...args).sales.length, 0);
	db.close();
});

test("only one lease wins and stale completions and cancellation fail across restart", (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lease-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const file = path.join(dir, "test.sqlite");
	let db = snapshots(file);
	db.begin("g");
	db.stage("g", "items", 0, Buffer.from("items"));
	db.publish("g", Buffer.from("meta"), { items: 1 });
	const a = ["g", "scope", "wh"],
		id = "request",
		cipher = Buffer.from("invoice");
	db.change(...a, 0, cipher);
	db.change(...a, 1, null, id, cipher);
	assert.equal(db.claim(...a, id, 0, "original", 100), true);
	db.close();
	db = snapshots(file);
	assert.equal(db.claim(...a, id, 1, "parallel", 150), false);
	assert.throws(() => db.change(...a, 2, null, id));
	assert.equal(db.claim(...a, id, 1, "recovery", 121000), true);
	assert.throws(() => db.finish(...a, id, "original", true, cipher));
	db.finish(...a, id, "recovery", true, cipher);
	assert.equal(db.claim(...a, id, 2, "duplicate", 900000), false);
	assert.throws(() => db.change(...a, 2, null, "refund", cipher, "wrong-id"));
	db.change(...a, 2, null, "refund", cipher, id);
	assert.equal(db.inventory().pending, 1);
	db.change(...a, 3, cipher);
	db.change(...a, 4, null, "replacement", cipher, undefined, true);
	assert.equal(db.inventory().pending, 1);
	assert.equal(db.claim(...a, "replacement", 0, "retry", 900000), false);
	db.close();
});
