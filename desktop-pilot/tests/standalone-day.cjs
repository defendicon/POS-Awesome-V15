const { _electron } = require("playwright-core");
const { DatabaseSync } = require("node:sqlite");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const test = require("node:test");
const os = require("node:os");

test("isolated standalone trading day survives abrupt exit and reconciles split returns", async (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "posa-day-"));
	const executablePath =
		process.env.POS_PILOT_EXE ||
		path.resolve(__dirname, "../out/win-unpacked/POS Offline Pilot.exe");
	let app, page;
	t.after(async () => {
		if (app) await app.close();
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	async function boot() {
		app = await _electron.launch({
			executablePath,
			args: [
				"--user-data-dir=" + dir,
				"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
			],
		});
		assert.equal(
			await app.evaluate(({ app }) => app.getPath("userData")),
			dir,
		);
		page = await app.firstWindow();
		await page.context().setOffline(true);
		await page.locator("[data-launches]").waitFor({ timeout: 15000 });
	}
	async function call(data) {
		const { value, error } = await page.evaluate(
			(d) => window.posPilot.terminal.standalone(d),
			data,
		);
		if (error) throw Error(error);
		return value;
	}
	await boot();
	const settings = {
		company: "QA Corner Market",
		warehouse: "QA Warehouse",
		priceList: "Retail",
		currency: "PKR",
		customer: "Walk-In",
		cash: "Cash",
		bank: "Card",
		timezone: "Asia/Karachi",
		precision: 2,
	};
	const pin = "483956";
	const admin = await call({
		op: "setup",
		name: "QA Manager",
		pin,
		settings,
	});
	let revision = 0;
	async function add(kind, rows) {
		revision = await page.evaluate(
			async (data) => {
				const { value, error } =
					await window.posPilot.terminal.standalone(data);
				if (error) throw Error(error);
				return value.revision;
			},
			{ op: "records", revision, kind, rows },
		);
	}
	const date = new Intl.DateTimeFormat("sv-SE", {
		timeZone: settings.timezone,
	}).format(new Date());
	const items = Array.from({ length: 5000 }, (_, i) => ({
		code: "QA" + i,
		unit: "Each",
		barcode: "8800" + i,
		name: "Tea " + i,
	}));
	const start = performance.now();
	await add("Items", items);
	await add(
		"Prices",
		items.map(({ code }) => ({
			item: code,
			unit: "Each",
			list: "Retail",
			rate: "5",
		})),
	);
	t.diagnostic(
		"5000 products + prices imported in " +
			Math.round(performance.now() - start) +
			" ms",
	);
	const item = "QA4999";
	await add("Units", [{ item, unit: "Pack", factor: "3", barcode: "998" }]);
	await add("Customers", [
		{ code: "C", name: "Sample buyer", list: "Trade" },
	]);
	await add("Prices", [{ item, list: "Trade", unit: "Pack", rate: "10" }]);
	await add("Suppliers", [{ code: "S", name: "QA Supplier" }]);
	revision = (
		await call({ op: "drawer", action: "Open", amount: "100", revision })
	).revision;
	await add("Purchases", [
		{
			date,
			reference: "PI1",
			supplier: "S",
			item,
			unit: "Pack",
			quantity: "2",
			rate: "7",
			paid: "10",
			method: "Cash",
		},
	]);
	await add("Expenses", [
		{ date, reference: "E1", account: "Fuel", amount: "5", method: "Cash" },
	]);
	const sale = {
		lines: [{ item, unit: "Pack", quantity: "2" }],
		customer: "C",
		discount: "10",
		percent: true,
		tax: "5",
		cash: "20",
		bank: "8",
	};
	const cmd = { op: "billing", sale, revision };
	const before = performance.now();
	const { receipt } = await call(cmd);
	t.diagnostic(
		"Sale with 5000 products in " +
			Math.round(performance.now() - before) +
			" ms",
	);
	assert.equal(receipt.total, 18.9);
	assert.equal(receipt.change, 9.1);
	const proc = app.process();
	const exited = require("node:events").once(proc, "exit");
	process.kill(await app.evaluate(() => process.pid), "SIGKILL");
	await exited;
	app = null;
	await boot();

	await call({ op: "unlock", id: admin.account.id, pin });
	await assert.rejects(call(cmd), /changed/);
	const b = await call({ op: "billing" });
	assert.equal(b.history.length, 1);
	assert.equal(b.balances.find((r) => r.item === item).quantity, 0);
	await assert.rejects(call({ ...cmd, revision: b.revision }), /Negative/);
	revision = b.revision;
	const refund = {
		original: receipt.reference,
		reason: "QA return",
		quantities: ["1"],
	};
	for (let i = 0; i < 2; i++) {
		const result = await call({ op: "billing", revision, refund });
		assert.equal(result.receipt.total, 9.45);
		revision = result.revision;
	}
	await assert.rejects(
		call({ op: "billing", revision, refund }),
		/remaining/,
	);
	assert.equal((await call({ op: "drawer" })).expected, 85);
	const closed = await call({
		op: "drawer",
		revision,
		action: "Close",
		amount: "85",
	});
	assert.equal(closed.history[0].difference, 0);
	assert.equal(
		(await call({ op: "billing" })).balances.find((r) => r.item === item)
			.quantity,
		6,
	);
	const copy = await call({ op: "backup" });
	assert.ok(fs.existsSync(copy.path));
	await app.close();
	app = null;
	const db = new DatabaseSync(path.join(dir, "standalone.sqlite"), {
		readOnly: true,
	});
	try {
		assert.equal(
			db.prepare("PRAGMA integrity_check").get().integrity_check,
			"ok",
		);
	} finally {
		db.close();
	}
});
