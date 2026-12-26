const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { siteOrigin, transport } = require("../transport.cjs");
const {
	prepare,
	openingContext,
} = require("../../frontend/src/offline/terminal/prepare.mjs");
const { snapshots } = require("../snapshots.cjs");

const user = "till@example.test";
test("stock and prices cannot expose out-of-profile items or supplier rates", async () => {
	const call = fixtures();
	const meta = await prepare(
		context(),
		async (name, args) => {
			const response = await call(name, args);
			if (name === "prices") {
				const base = response.changes[0].data;
				response.changes.push(
					{
						key: "outside",
						data: { ...base, name: "other", item_code: "OUT" },
					},
					{
						key: "cost",
						data: {
							...base,
							name: "cost",
							selling: 0,
							buying: 1,
							price_list: "Cost",
						},
					},
				);
				response.scope.record_count = 3;
			}
			if (name === "stock")
				response.changes.push({
					key: "stock::OUT",
					data: { warehouse: "WH", item_code: "OUT", actual_qty: 2 },
				});
			return response;
		},
		async () => {},
	);
	assert.equal(meta.counts.stock, 1);
	assert.equal(meta.counts.prices, 1);
});
test("a closed shift on reconnect invalidates prior local authorization", async () => {
	const {
		terminal,
	} = require("../../frontend/src/offline/terminal/controller.mjs");
	let blocked = false;
	const store = {
		active: async () => ({ id: "one", meta: context(), guard: {} }),
		guard: async (_id, value) => {
			blocked = value.revoked;
		},
	};
	const controller = terminal({
		store,
		login: async () => ({
			site: context().site,
			call: async (name) => (name === "user" ? user : ""),
			clear: async () => {},
		}),
	});
	await assert.rejects(controller.run("login", "https://example.test"));
	assert.equal(blocked, true);
});
test("clock rollback, expiry, stale block and failed PIN attempts", () => {
	const {
		policy,
		nextAttempt,
	} = require("../../frontend/src/offline/terminal/access.mjs");
	const meta = {
		started: 1000,
		prepared: 2000,
		profile: {
			posa_offline_cache_max_age_hours: 1,
			posa_offline_stale_cache_action: "Block",
		},
	};
	assert.throws(() => policy(meta, { last: 3000 }, 2500));
	assert.throws(() => policy(meta, {}, 1500));
	assert.throws(() => policy(meta, {}, 4000000));
	assert.throws(() => policy(meta, {}, 5000, 4000));
	meta.profile.posa_offline_stale_cache_action = "Warn";
	assert.equal(policy(meta, {}, 4000000).stale, true);
	let status = {};
	for (let i = 0; i < 5; i++) status = nextAttempt(status, 5000);
	assert.equal(status.locked_until, 305000);
});
test("price pagination uses offset while customer pagination uses name", async () => {
	const api = fixtures();
	const manifest = await prepare(
		context(),
		async (name, args) => {
			const result = await api(name, args);
			if (name === "prices") {
				result.scope.record_count = 2;
				if (args.offset === 0) {
					result.has_more = true;
					result.next_offset = 1;
				} else {
					assert.equal(args.offset, 1);
					result.changes[0].data.name = "P2";
				}
			}
			if (name === "customers") {
				if (!args.start_after) result.has_more = true;
				else {
					assert.equal(args.start_after, "C");
					result.changes[0].data.name = "C2";
				}
			}
			return result;
		},
		async () => {},
	);
	assert.equal(manifest.counts.prices, 2);
	assert.equal(manifest.counts.customers, 2);
});
const opening = {
	pos_profile: {
		name: "Main",
		company: "A",
		warehouse: "WH",
		currency: "PKR",
		selling_price_list: "Retail",
		modified: "2026-12-19",
		payments: [],
	},
	pos_opening_shift: {
		name: "Open1",
		user,
		company: "A",
		pos_profile: "Main",
		status: "Open",
		docstatus: 1,
	},
	company: { default_currency: "PKR" },
};
const context = () => openingContext("https://example.test", user, opening);
test("mobile host can prepare a locked terminal without granting data access", async () => {
	const {
		terminal,
	} = require("../../frontend/src/offline/terminal/controller.mjs");
	let current = null;
	const store = {
		active: async () => current,
		begin: async () => {},
		stage: async () => {},
		publish: async (id, meta) => {
			current = { id, meta, guard: {} };
		},
	};
	const controller = terminal({
		store,
		login: async () => ({
			site: context().site,
			call: fixtures(),
			clear: async () => {},
		}),
	});
	await controller.run("login", context().site);
	const info = await controller.run("prepare");
	assert.equal(info.locked, true);
	assert.equal(info.counts.items, 2);
	await assert.rejects(
		controller.run("search", { resource: "items", query: "" }),
		/Unlock/,
	);
});
test("locking during preparation cannot publish a later response", async () => {
	const {
		terminal,
	} = require("../../frontend/src/offline/terminal/controller.mjs");
	let published = false;
	const store = {
		active: async () => null,
		begin: async () => {},
		stage: async () => {
			await controller.lock();
		},
		publish: async () => {
			published = true;
		},
	};
	const controller = terminal({
		store,
		login: async () => ({
			site: context().site,
			call: fixtures(),
			clear: async () => {},
		}),
	});
	await controller.run("login", context().site);
	await assert.rejects(controller.run("prepare"), /locked/);
	assert.equal(published, false);
});
function fixtures() {
	const item = (code) => ({
		key: "item::" + code,
		data: { item_code: code, item_name: "Test " + code },
	});
	return async (name, args = {}) => {
		if (name === "user") return user;
		if (name === "opening") return opening;
		if (name === "cashiers") return [];
		if (name === "terminal")
			return { pos_profile: "Main", active_cashier: null, locked: true };
		const changes = {
			bootstrap: [
				{
					key: "bootstrap_config",
					data: {
						profile_name: "Main",
						company: "A",
						profile_modified: "2026-12-19",
					},
				},
				{
					key: "price_list_meta",
					data: { selected_price_list: "Retail" },
				},
			],
			items: [item(args.start_after ? "B" : "A")],
			customers: [
				{
					key: "customer::C",
					data: {
						name: "C",
						customer_name: "علی",
						default_price_list: "Trade",
					},
				},
			],
			prices: [
				{
					key: "item_price::P",
					data: {
						name: "P",
						item_code: "A",
						price_list: "Retail",
						price_list_rate: 0,
						currency: "PKR",
						uom: "Box",
					},
				},
			],
			stock: [
				{
					key: "stock::A",
					data: { item_code: "A", warehouse: "WH", actual_qty: -2 },
				},
			],
			rules: [],
			currencies: [{ key: "currency_options", data: ["PKR"] }],
			payments: [
				{
					key: "payment_method_currencies",
					data: { pos_profile: "Main", company: "A", mapping: {} },
				},
			],
		}[name];
		return {
			schema_version:
				name === "customers"
					? "2026-05-20"
					: name === "prices"
						? "2026-12-19"
						: "2026-04-09",
			changes,
			deleted: [],
			has_more: name === "items" && !args.start_after,
			next_watermark: "2026-12-19",
			scope: name === "prices" ? { record_count: 1 } : undefined,
		};
	};
}
test("HTTPS origin and authenticated read-only transport", async () => {
	assert.equal(siteOrigin("https://example.test/"), "https://example.test");
	for (const url of [
		"http://example.test",
		"https://u:p@example.test",
		"https://example.test/path",
		"file:///C:/",
		"https://example.test?a=1",
	])
		assert.throws(() => siteOrigin(url));
	const call = transport("https://example.test", async (url, opts) => {
		assert.equal(opts.method, "GET");
		assert.equal(opts.redirect, "error");
		assert.equal(new URL(url).searchParams.get("pos_profile"), "A & B");
		return Response.json({ message: { ok: true } });
	});
	assert.deepEqual(await call("items", { pos_profile: "A & B" }), {
		ok: true,
	});
	await assert.rejects(call("frappe.client.delete"));
	for (const res of [
		new Response("<html>Login</html>"),
		Response.json({ message: "Guest" }),
		Response.json({}, { status: 403 }),
	])
		await assert.rejects(
			transport("https://example.test", async () => res)("user"),
		);
});
test("only the current user's submitted open shift and matching company are accepted", () => {
	assert.throws(() => openingContext("site", user, ""));
	for (const change of [
		{ user: "other" },
		{ company: "B" },
		{ pos_profile: "Else" },
		{ docstatus: 0 },
		{ status: "Closed" },
	])
		assert.throws(() =>
			openingContext("site", user, {
				...opening,
				pos_opening_shift: { ...opening.pos_opening_shift, ...change },
			}),
		);
});
test("pages preserve zero prices, negative quantities, Unicode and correct cursors", async () => {
	const seen = [];
	const result = await prepare(context(), fixtures(), async (page) =>
		seen.push(page),
	);
	assert.equal(result.counts.items, 2);
	assert.equal(seen.find((p) => p.resource === "items").cursor, "A");
	assert.equal(
		seen.find((p) => p.resource === "prices").rows[0].price_list_rate,
		0,
	);
	assert.equal(
		seen.find((p) => p.resource === "customers").rows[0].customer_name,
		"علی",
	);
	assert.equal(
		seen.find((p) => p.resource === "stock").rows[0].actual_qty,
		-2,
	);
});
test("reject a stalled cursor, bad price count, wrong warehouse, session change and interrupted page", async () => {
	for (const problem of [
		"cursor",
		"count",
		"warehouse",
		"user",
		"network",
		"schema",
		"profile",
	]) {
		const fetch = fixtures();
		await assert.rejects(
			prepare(
				context(),
				async (name, args) => {
					const res = await fetch(name, args);
					if (name === "items" && args.start_after) {
						if (problem === "network") throw Error("offline");
						if (problem === "cursor") return fetch(name, {});
					}
					if (problem === "schema" && name === "customers")
						res.schema_version = "old";
					if (problem === "count" && name === "prices")
						res.scope.record_count = 3;
					if (problem === "warehouse" && name === "stock")
						res.changes[0].data.warehouse = "B";
					if (problem === "user" && name === "user") return "other";
					if (problem === "profile" && name === "opening")
						return {
							...opening,
							pos_profile: {
								...opening.pos_profile,
								modified: "newer",
							},
						};
					return res;
				},
				async () => {},
			),
		);
	}
});
test("partial staging never replaces active data across restarts", (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-stage-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const file = path.join(dir, "test.sqlite");
	let s = snapshots(file);
	s.begin("g1");
	s.stage("g1", "items", 0, Buffer.from("cipherA"));
	s.publish("g1", Buffer.from("metaA"), { items: 1 });
	s.begin("g2");
	s.stage("g2", "items", 0, Buffer.from("cipherB"));
	assert.throws(() => s.publish("g2", Buffer.from("metaB"), { items: 2 }));
	s.close();
	s = snapshots(file);
	assert.equal(s.active().generation, "g1");
	assert.equal(Buffer.from(s.page("g1", "items", 0)).toString(), "cipherA");
	assert.throws(() => s.page("g2", "items", 0));
	s.begin("g3");
	assert.throws(() => s.stage("g2", "items", 1, Buffer.from("stale")));
	s.publish("g3", Buffer.from("metaC"), {});
	assert.throws(() => s.page("g1", "items", 0));
	s.close();
});

test("delta reuse, boundary shifts, edits, deletion and invalid references", async () => {
	const {
		deltaPage,
	} = require("../../frontend/src/offline/terminal/prepare.mjs");
	const a = "a".repeat(64),
		b = "b".repeat(64),
		c = "c".repeat(64);
	const saved = async (_, i) =>
		i === 0
			? {
					rows: [{ code: "A" }, { code: "B" }],
					digests: [a, b],
					pageDigest: "old",
				}
			: null;
	const same = await deltaPage(
		"items",
		{},
		0,
		saved,
		async (_, __, known, previous) => {
			assert.deepEqual(known, []);
			assert.equal(previous, "old");
			return { unchanged: true, page_digest: "old", delta_version: 1 };
		},
	);
	assert.equal(same.downloaded, 0);
	assert.equal(same.changes.length, 2);
	const updated = await deltaPage(
		"items",
		{},
		0,
		saved,
		async (_, __, known, previous) => {
			if (previous) return { compare_rows: true };
			assert.deepEqual(known, [a, b]);
			return {
				delta_version: 1,
				changes: [
					{ digest: b },
					{ digest: c, key: "C", data: { code: "C" } },
				],
			};
		},
	);
	assert.equal(updated.downloaded, 1);
	assert.deepEqual(
		updated.changes.map((r) => r.data.code),
		["B", "C"],
	);
	await assert.rejects(
		deltaPage("items", {}, 1, saved, async () => ({
			delta_version: 1,
			changes: [{ digest: c }],
		})),
		/Missing saved/,
	);
});

test("journal sync skips catalog pages, handles removals, pagination and retry", async () => {
	const pages = {},
		base = fixtures();
	const stage = async (page) => {
		pages[page.resource + page.page] = page;
	};
	const prior = await prepare(context(), base, stage);
	prior.checkpoint = { epoch: "db", batch: 1 };
	let batch = 1,
		fail = false,
		calls = 0;
	const baseline = { ...pages };
	const read = async (r, i) => baseline[r + i];
	const call = async (op, args, csrf) => {
		if (op === "handover")
			return {
				opening: "Open1",
				profile: "Main",
				user,
				csrf_token: "test",
			};
		if (op === "bootstrap") {
			const reply = await base(op, args);
			reply.changes[0].data.checkout = { terminal_version: 14 };
			return reply;
		}
		if (op === "checkpoint") {
			assert.equal(csrf, "test");
			return { epoch: "db", batch, more: false };
		}
		if (op === "changes") {
			calls++;
			assert.equal(args.start, 1);
			const blank = () => ({
				customers: [],
				items: [],
				stock: [],
				prices: [],
				rules: [],
			});
			const patch = {
				rows: blank(),
				removed: blank(),
				reload: [],
				next: null,
			};
			if (args.position[0] === 1) {
				patch.rows.stock.push({
					warehouse: "WH",
					actual_qty: 3,
					item_code: "A",
				});
				patch.removed.customers.push(
					require("node:crypto")
						.createHash("sha256")
						.update("C")
						.digest("hex"),
				);
				patch.next = [2, 3];
			} else {
				if (fail) throw Error("interrupted");
				patch.rows.customers = Array.from({ length: 202 }, (_, i) => ({
					name: "C" + i,
				}));
			}
			return patch;
		}
		assert.ok(["user", "opening", "cashiers", "terminal"].includes(op), op);
		return base(op, args);
	};
	const refresh = () => prepare(context(), call, stage, read, prior);
	assert.equal((await refresh()).downloaded, 0);
	assert.equal(calls, 0);
	batch = 2;
	fail = true;
	await assert.rejects(refresh(), /interrupted/);
	assert.equal(prior.checkpoint.batch, 1);
	fail = false;
	const next = await refresh();
	assert.equal(next.checkpoint.batch, 2);
	assert.equal(next.counts.customers, 202);
	assert.equal(next.pages.customers, 2);
	assert.equal(pages.stock0.rows[0].actual_qty, 3);
	assert.equal(next.counts.items, 2);
	assert.equal(next.downloaded, 203);
});
test("stale journal, migration and incomplete patch cannot advance a local cursor", async () => {
	const {
		changeWindow,
	} = require("../../frontend/src/offline/terminal/changes.mjs");
	const saved = { checkpoint: { epoch: "db", batch: 1 } };
	for (const head of [
		{ epoch: "new", batch: 2, more: false },
		{ epoch: "db", batch: 258, more: false },
		{ fallback: true },
	]) {
		assert.equal(
			(await changeWindow(async () => head, context(), saved, {}))
				.patches,
			undefined,
		);
	}
	await assert.rejects(
		changeWindow(
			async (op) =>
				op === "checkpoint"
					? { epoch: "db", batch: 2, more: false }
					: { rows: {} },
			context(),
			saved,
			{},
		),
		/Incomplete/,
	);
});

test("a mobile host retries a lost opening and a lost closing without reassigning sales", async () => {
	const { discoverShift, openDeviceShift } = require("../../frontend/src/offline/terminal/deviceShifts.mjs");
	const inv = { revision: 0, pending: 0, drafts: 0 };
	const store = {
		inventory: () => inv,
		mark: (rev, assignment) => {
			assert.equal(rev, inv.revision++);
			inv.assignment = assignment;
		},
	};
	const profiles = [{ name: "Main", company: "A", modes: ["Cash"] }];
	const check = () => {};
	let created, finished;
	const source = { site: "https://example.test", call: (op, args) => {
		if (op === "openShift") {
			assert.equal(inv.assignment.marker, args.marker);
			created = args.marker;
			throw Error("lost response");
		}
		assert.equal(args.native, 1);
		if (created) assert.equal(args.register, created);
		return created && !finished ? { ...opening, register: created, device_registers: true }
			: { profiles, csrf_token: "csrf", finished };
	}};
	const {setup} = await discoverShift(store, source, user, check);
	await assert.rejects(openDeviceShift(store, source, setup, {profile:"Main", balances:{Cash:10}},
		()=>crypto.randomUUID(),check), /lost response/);
	await assert.rejects(discoverShift(store, source, "wrong", check), /original/);
	const {target} = await discoverShift(store, source, user, check);
	assert.equal(target.opening, "Open1");
	assert.equal(inv.assignment.state, "arming");
	inv.assignment.state = "releasing";
	inv.pending = 1;
	finished = created;
	await assert.rejects(discoverShift(store, source, user, check), /original/);
	inv.pending = 0;
	await discoverShift(store, source, user, check);
	assert.equal(inv.assignment.state, "web");
	assert.equal(inv.assignment.terminal, "");
});

test("dedicated recovery requires server evidence, original scope and an empty backed-up register", async () => {
	const { discoverShift } = require("../../frontend/src/offline/terminal/deviceShifts.mjs");
	const { scopeOf } = require("../../frontend/src/offline/terminal/handover.mjs");
	const meta = { ...context(), register: "old" };
	const assignment = { state: "native", marker: "old", device: "pc", dedicated: true,
		site: meta.site, user: meta.user, independent: true, scope: scopeOf(meta) };
	const inv = { revision: 5, assignment, pending: 0, drafts: 0, reports: 0, activeShifts: 0, openCarts: 0 };
	const proof = { user: meta.user, marker: "old", state: "Missing", opening: null };
	const reply = { recovery: proof, csrf_token: "token", profiles: [meta.profile] };
	let mark, backups = 0;
	const discover = (extra = {}, response = {}, customers = []) => discoverShift({
		customers: { list: () => customers },
		inventory: () => ({ ...inv, ...extra }), active: () => ({meta}),
		backup: () => ++backups, mark: (rev, next) => { assert.equal(rev, 5); mark = next; },
	}, { site: meta.site, call: () => ({ ...reply, ...response }) }, meta.user, () => {});
	for (const key of ["pending", "drafts", "reports", "activeShifts", "openCarts"])
		await assert.rejects(discover({[key]:1}), /Reconcile/);
	for (const patch of [{local:true}, {cashPending:true}, {queue:[{}]}, {start:{}}, {cashQueue:[{}]}, {scope:"other"}])
		await assert.rejects(discover({assignment:{...assignment, ...patch}}));
	for (const recovery of [null, {...proof,marker:"other"}, {...proof,user:"other"}, {...proof,opening:"other"}, {...proof,state:"Active"}])
		await assert.rejects(discover({}, {recovery}));
	await assert.rejects(discover({}, {}, [{}]), /customers/);
	await assert.rejects(discover({}, {profiles:[{...meta.profile, warehouse:"other"}]}), /Profile/);
	assert.equal(backups, 0);
	assert.equal(mark, undefined);
	assert.equal((await discover()).setup.recovered, true);
	assert.equal(backups, 1);
	assert.equal(mark.state, "web");
	assert.equal(mark.device, "pc");
	assert.equal(mark.terminal, "");
	assert.equal(mark.rewardsReleased, true);
});

test("offline register chain survives restart, review and lost opening and closing replies", async () => {
	const {scopeOf} = require("../../frontend/src/offline/terminal/handover.mjs");
	const {localMeta, countSheet, commitShift, replayShifts, shiftStatus} =
		require("../../frontend/src/offline/terminal/offlineShifts.mjs");
	const meta = {
		site: "https://shop.test", user, opening: "S1", register: "first",
		profile: {name: "P", warehouse: "W", company: "C"},
		openingBalances: {Cash: 10}, companyCurrency: "PKR", cashiers: [{user}],
		bootstrap: {checkout: {precision: 2}},
	};
	let revision = 0, n = 0, assignment = {
		state: "native", dedicated: true, marker: "first", device: "device", terminal: "key", scope: scopeOf(meta),
	};
	const store = {
		inventory: async () => structuredClone({revision, assignment}),
		mark: async (expected, value) => {
			assert.equal(expected, revision++);
			assignment = JSON.parse(JSON.stringify(value));
		},
	};
	const snapshot = () => ({meta: localMeta(meta, assignment)});
	const check = () => {};
	const sale = {own: true, invoice: {posa_client_request_id: "sale"}, journal: {state:"review"}};
	const read = async ({meta}) => ({revision, sales: meta.opening === "S1" ? [sale] : []});
	const totals = sales => sales.length ? [{mode:"Cash",currency:"PKR",pending:5,submitted:0}] : [];
	for (const block of ["activeShifts","openCarts"]) {
		await assert.rejects(countSheet(snapshot(),{assignment,revision,[block]:1},read,totals),/Clear drafts/);
	}
	async function record(amount) {
		const current = snapshot();
		const preview = await countSheet(current,await store.inventory(),read,totals);
		const args = {current,store,preview,generate:()=>String(++n),check,now:()=>1000,access:{token:"grant"}};
		await assert.rejects(commitShift({...args,counts:[-1]}),/Reload/);
		await commitShift({...args,counts:[amount]});
		await assert.rejects(commitShift({...args,counts:[amount]}),/Reload/);
		return preview.rows[0].expected;
	}
	assert.equal(await record(15),15);
	assert.equal(await record(7),0);
	assert.equal(await record(8),7);
	await record(9);
	assert.equal(shiftStatus(snapshot().meta,assignment).queuedShifts,3);
	const sequence = [];
	let dropClose = true, dropOpen = true;
	const source = {site:meta.site,call:async (op,args,csrf)=>{
		if (op === "user") return user;
		if (op === "opening") return {csrf_token:"csrf"};
		assert.equal(csrf,"csrf");
		assert.equal(args.offline.token,"grant");
		sequence.push([op,args.marker]);
		if (op === "openShift") {
			if (dropOpen) { dropOpen=false; throw Error("lost opening"); }
			return {register:args.marker,pos_opening_shift:{name:"POSA-OFF-"+args.marker,user,pos_profile:"P"}};
		}
		if (dropClose) { dropClose=false; throw Error("lost closing"); }
		return {opening:args.opening,marker:args.marker,finished:true};
	}};
	const drain = () => replayShifts({store,current:snapshot(),check,source,read,
		runner:()=>async()=>({state:"ready"})});
	assert.equal((await drain()).request,"sale");
	assert.deepEqual(sequence,[]);
	sale.journal.state="submitted";
	await assert.rejects(drain(),/lost closing/);
	await assert.rejects(drain(),/lost opening/);
	assert.equal((await drain()).state,"ready");
	assert.deepEqual(sequence,[["syncClose","first"],["syncClose","first"],["openShift","1"],
		["openShift","1"],["syncClose","1"],["openShift","3"]]);
	assert.equal(snapshot().meta.opening,"POSA-OFF-3");
	assert.equal(shiftStatus(snapshot().meta,assignment).queuedShifts,0);
	assert.equal(JSON.stringify(assignment).includes("grant"),false);
});

test("locked delivery checks scope, remembered account and ownership without granting access", async () => {
	const {
		terminal,
	} = require("../../frontend/src/offline/terminal/controller.mjs");
	const {
		scopeOf,
	} = require("../../frontend/src/offline/terminal/handover.mjs");
	const meta = {
		site: "https://shop.test",
		user,
		opening: "S1",
		profile: { name: "Shop", company: "Co", warehouse: "W" },
		cashiers: [{ user: "cashier" }, { user: "other" }],
	};
	const guard = {};
	const assignment = {
		scope: scopeOf(meta),
		state: "native",
		marker: "m",
		terminal: "secret",
	};
	const inv = { assignment, pending: 2 };
	const store = {
		active: async () => ({ meta, guard, id: "g" }),
		inventory: async () => inv,
	};
	const owner = {
		user,
		opening: "S1",
		profile: "Shop",
		marker: "m",
		state: "Native",
	};
	let account = "other",
		cleared = 0,
		restored = 0;
	const replayed = [];
	const controller = terminal({
		store,
		restoreBackground: async (site, expected, signal) => {
			restored++;
			assert.equal(expected, user);
			assert.equal(signal.aborted, false);
			return {
				site,
				clear: async () => {
					cleared++;
				},
				call: async (op) => (op === "user" ? account : owner),
			};
		},
		registerFor: async (_store, _current, cashier) => ({
			cashier: cashier.user,
			sales: [{ own: true, journal: { state: "queued" } }],
		}),
		createReplay:
			({ read }) =>
			async () => {
				replayed.push((await read()).cashier);
				inv.pending--;
				return { state: "ready" };
			},
	});
	guard.revoked = true;
	assert.equal(await controller.background(), "review");
	guard.revoked = false;
	assignment.scope = "wrong";
	assert.equal(await controller.background(), "review");
	assert.equal(restored, 0);
	assignment.scope = scopeOf(meta);
	assert.equal(await controller.background(), "auth");
	account = user;
	owner.marker = "wrong";
	assert.equal(await controller.background(), "review");
	assert.equal(cleared, 2);
	assert.deepEqual(replayed, []);
	owner.marker = "m";
	assert.equal(await controller.background(), "idle");
	assert.deepEqual(replayed, ["cashier", "other"]);
	assert.equal(await controller.background(), "idle");
	assert.equal(restored, 3);
	assert.equal(cleared, 3);
	await assert.rejects(controller.run("checkout", { op: "read" }), /Unlock/);
	assert.deepEqual(await controller.run("sync"), { state: "auth" });
});

test("background delivery is single flight and forget interrupts it", async () => {
	const {
		terminal,
	} = require("../../frontend/src/offline/terminal/controller.mjs");
	const {
		scopeOf,
	} = require("../../frontend/src/offline/terminal/handover.mjs");
	const meta = {
		site: "https://shop.test",
		user,
		opening: "S1",
		profile: { name: "P" },
		cashiers: [],
	};
	let start,
		release,
		cleared = false,
		forgotten = false;
	const started = new Promise((resolve) => {
		start = resolve;
	});
	const controller = terminal({
		store: {
			active: async () => ({ meta, guard: {} }),
			inventory: async () => ({
				pending: 1,
				assignment: { scope: scopeOf(meta), state: "native" },
			}),
		},
		forget: async () => {
			forgotten = true;
		},
		restoreBackground: async (site, _user, signal) => ({
			site,
			clear: async () => {
				cleared = true;
			},
			call: async (op) => {
				assert.equal(op, "user");
				start();
				await new Promise((resolve) => {
					release = resolve;
				});
				assert.ok(signal.aborted);
				return user;
			},
		}),
	});
	const task = controller.background();
	await started;
	assert.equal(await controller.background(), "busy");
	await controller.run("forgetSession");
	release();
	assert.equal(await task, "busy");
	assert.ok(cleared && forgotten);
});

test("locked catalog refresh preserves grants and lockout and yields to a cashier", async () => {
	const { terminal } = require("../../frontend/src/offline/terminal/controller.mjs");
	const { scopeOf } = require("../../frontend/src/offline/terminal/handover.mjs");
	const api = fixtures();
	const meta = await prepare(context(), api, async () => {});
	meta.cashiers = [{ user, offline_access: { version: 1, expires_at: 123 } }];
	const guard = { failures: 4, locked_until: Date.now() + 90000, last: Date.now() };
	const assignment = { state: "native", marker: "register", scope: scopeOf(meta) };
	let revision = 1,
		openCarts = 1,
		restores = 0,
		mode = "normal",
		published;
	const store = {
		active: async () => ({ meta, guard, id: "old" }),
		inventory: async () => ({ assignment, revision, openCarts }),
		begin: async () => {},
		stage: async () => {
			if (mode === "abort") controller.interruptBackground();
			if (mode === "cart") revision++;
		},
		publishLocked: async (...args) => {
			published = args;
		},
	};
	const controller = terminal({
		store,
		restoreBackground: async (site) => {
			restores++;
			return {
				site,
				clear: async () => {},
				call: async (op, args) => {
					if (op === "handover")
						return {
							user,
							opening: meta.opening,
							profile: meta.profile.name,
							state: "Native",
							marker: assignment.marker,
							csrf_token: "csrf",
						};
					if (op === "cashiers") {
						assert.equal(args.include_offline_access, 0);
						return mode === "removed"
							? []
							: [
									{
										user,
										enabled: 1,
										pin_length: 4,
										offline_access: { expires_at: 999 },
									},
								];
					}
					return api(op, args);
				},
			};
		},
	});
	assert.equal(await controller.background(), "deferred");
	assert.equal(restores, 0);
	openCarts = 0;
	for (const [scenario, state] of [
		["removed", "review"],
		["abort", "busy"],
		["cart", "deferred"],
	]) {
		mode = scenario;
		assert.equal(await controller.background(), state);
		assert.equal(published, undefined);
	}
	mode = "normal";
	assert.equal(await controller.background(), "updated");
	const [id, updated, saved, from, version] = published;
	assert.notEqual(id, "old");
	assert.equal(from, "old");
	assert.equal(version, revision);
	assert.equal(saved.locked_until, guard.locked_until);
	assert.equal(saved.failures, 4);
	assert.deepEqual(updated.cashiers, meta.cashiers);
	assert.equal(updated.onlineCashier, null);
	await assert.rejects(controller.run("checkout", { op: "read" }), /Unlock/);
});

test("catalog activation rejects stale locked publications and swaps the guard atomically", () => {
	const db = snapshots(":memory:");
	try {
		db.begin("a");
		db.stage("a", "stock", 0, Buffer.from("one"));
		db.publish("a", Buffer.from("old"), { stock: 1 });
		db.guard("a", Buffer.from("old guard"));
		db.begin("b");
		db.stage("b", "stock", 0, Buffer.from("two"));
		const lock = { guard: Buffer.from("new guard"), revision: 0, from: "a" };
		const publish = (options) =>
			db.publish("b", Buffer.from("new"), { stock: 1 }, options);
		assert.throws(() => publish({ ...lock, revision: 1 }));
		assert.throws(() => publish({ ...lock, from: "unknown" }));
		assert.equal(db.active().generation, "a");
		assert.equal(Buffer.from(db.active().guard).toString(), "old guard");
		publish(lock);
		assert.equal(db.active().generation, "b");
		assert.equal(Buffer.from(db.active().guard).toString(), "new guard");
	} finally {
		db.close();
	}
});

test("catalog listener coalesces writes and catches up after reconnect without forwarding payloads", async () => {
	const { listenCatalog } = require("../../frontend/src/offline/terminal/catalogEvents.mjs");
	const { EventEmitter } = require("node:events");
	const socket = new EventEmitter();
	socket.connect = () => socket.emit("connect");
	socket.disconnect = () => { socket.closed = true; };
	const calls = [];
	const stop = listenCatalog(socket, (...args) => calls.push(args), 5);
	const wait = () => new Promise(resolve => setTimeout(resolve, 25));
	await wait();
	for (let i = 0; i < 50; i++) socket.emit("posa_catalog_changed", { item: i });
	await wait();
	socket.emit("connect");
	await wait();
	socket.emit("posa_catalog_changed");
	stop();
	await wait();
	assert.equal(socket.closed, true);
	assert.equal(socket.listenerCount("posa_catalog_changed"), 0);
	assert.deepEqual(calls, [[], [], []]);
});

test("sync status exposes committed times and device-wide counts without customer data", async () => {
	const { syncMonitor } = require("../../frontend/src/offline/terminal/syncStatus.mjs");
	let now = 900;
	const monitor = syncMonitor(() => {}, () => now);
	const inv = {
		pending: 3, reports: 2, drafts: 8,
		assignment: { start: { token: "secret" }, queue: [{}, { start: { token: "secret" } }] },
	};
	const store = {
		active: async () => ({meta: {prepared: 500, user: "secret"}}),
		inventory: async () => inv,
	};
	monitor.connection("fallback");
	await assert.rejects(monitor.track("refresh", async () => { throw Error("HTTP 503 secret"); }));
	monitor.delivery("uncertain");
	let state = await monitor.snapshot(store);
	assert.equal(state.lastCatalog, 500);
	assert.equal(state.lastInvoice, null);
	assert.deepEqual(state.pending, {invoices:3,reports:2,openings:2,closings:2,total:9});
	assert.equal(state.errors.length, 2);
	assert.equal(JSON.stringify(state).includes("secret"), false);
	monitor.connection("live");
	await monitor.track("background", async () => {
		assert.equal((await monitor.snapshot(store)).syncing, true);
		return "updated";
	});
	monitor.delivery("submitted");
	now++;
	state = await monitor.snapshot(store);
	assert.equal(state.lastInvoice, 900);
	assert.equal(state.realtime, "live");
	assert.equal(state.syncing, false);
	assert.deepEqual(state.errors, []);
	await monitor.track("sync", async () => ({state:"waiting"}));
	assert.match((await monitor.snapshot(store)).errors[0].message, /confirmation/);
	await monitor.track("sync", async () => ({state:"ready"}));
	assert.deepEqual((await monitor.snapshot(store)).errors, []);
	store.inventory = async () => { throw Error("secret"); };
	state = await monitor.snapshot(store);
	assert.equal(state.pending, null);
	assert.equal(state.errors[0].source, "Storage");
	assert.equal(JSON.stringify(state).includes("secret"), false);
});

test("a signal arriving during a catalog download remains pending until the next successful refresh", async () => {
	const { syncMonitor } = require("../../frontend/src/offline/terminal/syncStatus.mjs");
	const monitor = syncMonitor(() => {});
	const store = {
		active: async () => ({meta: {prepared: 700}}),
		inventory: async () => ({pending:0}),
	};
	monitor.catalogChanged();
	await monitor.track("refresh", async () => {
		monitor.catalogChanged();
		return {state:"updated"};
	});
	assert.equal((await monitor.snapshot(store)).catalogPending, true);
	await monitor.track("background", async () => "deferred");
	assert.equal((await monitor.snapshot(store)).deferred, true);
	await monitor.track("background", async () => "updated");
	const status = await monitor.snapshot(store);
	assert.equal(status.deferred, false);
	assert.equal(status.catalogPending, false);
	assert.equal(status.lastCatalog, 700);
});

test("history bounds, groups retries and protects unreadable storage", async () => {
	const { syncMonitor } = require("../../frontend/src/offline/terminal/syncStatus.mjs");
	const store = {active:async()=>null,inventory:async()=>({pending:0})};
	let saves = 0;
	const monitor = syncMonitor(()=>{},()=>456,{
		load:async()=>{throw Error("private");},
		save:async()=>{saves++;},
	});
	for(let i=0;i<105;i++) monitor.delivery("submitted");
	monitor.delivery("review");
	monitor.delivery("review");
	const state = await monitor.snapshot(store);
	assert.equal(state.history.length,100);
	assert.equal(state.history[0].count,2);
	assert.equal(state.errors[0].source,"History");
	assert.equal(saves,0);
	assert.doesNotMatch(JSON.stringify(state),/private/);
});

test("search and checkout share pages, preserve price order and isolate quote mutations", async () => {
	const { catalogIndex } = require("../../frontend/src/offline/terminal/catalogIndex.mjs");
	const reads = [];
	const check = () => {};
	const index = catalogIndex({
		page: (id, resource, n) => {
			reads.push([id, resource, n]);
			return { rows: [
				{ item_code: "B", price_list_rate: n, customer: { name: "C" } },
				{ item_code: "A", price_list_rate: n + 10 },
			] };
		},
	});
	const current = { id: "a", meta: { pages: { prices: 2 } } };
	const keys = new Set(["A", "B"]);
	const first = await index.page("a", "prices", 0, check);
	assert.equal(reads.length, 1);
	assert.ok(index.matches(first[0], ["item_code", "customer"], ["b", "name"]));
	const selection = await index.select(current, "prices", keys, check);
	assert.deepEqual(selection.rows.map(r => r.price_list_rate), [0, 10, 1, 11]);
	selection.rows[0].customer.name = "edited";
	for (let i = 0; i < 20; i++) {
		const quote = await index.select(current, "prices", ["B"], check);
		assert.equal(quote.rows[0].customer.name, "C");
	}
	assert.equal(reads.length, 2);
	await assert.rejects(index.page("a", "prices", 0, () => { throw Error("locked"); }), /locked/);
	current.id = "b";
	await index.select(current, "prices", keys, check);
	assert.equal(reads.length, 4);
	index.clear();
	await index.page("b", "prices", 0, check);
	assert.equal(reads.length, 5);
});

test("catalog drops in-flight reads on lock and retries failed pages", async () => {
	const { catalogIndex } = require("../../frontend/src/offline/terminal/catalogIndex.mjs");
	let attempts = 0;
	const index = catalogIndex({
		page: async () => {
			attempts++;
			if (attempts === 1) index.clear();
			if (attempts === 2) throw Error("unavailable");
			return { rows: [{ name: "C", customer_name: "Buyer " + attempts }] };
		},
	});
	const read = () => index.page("g", "customers", 0, () => {});
	await assert.rejects(read(), /Catalog changed/);
	await assert.rejects(read(), /unavailable/);
	assert.equal((await read())[0].customer_name, "Buyer 3");
});

test("only a confirmed matching ERP closure blocks the original register and preserves its queue", async () => {
	const { scopeOf, checkClosure } = require("../../frontend/src/offline/terminal/handover.mjs");
	const meta = context();
	const assignment = {independent:true, state:"native", marker:"original", scope:scopeOf(meta), queue:[{opening:"prior"}]};
	const inv = {assignment, revision:42};
	const owner = {user:meta.user, profile:meta.profile.name, opening:meta.opening, marker:"original", state:"Closed"};
	const marks = [];
	const store = { mark: async (...args) => marks.push(args) };
	for (const change of [{state:"Native"}, {opening:"other"}, {marker:"other"}, {profile:"other"}, {user:"other"}]) {
		assert.equal(await checkClosure(store, meta, inv, {...owner, ...change}, () => {}), false);
	}
	assert.equal(await checkClosure(store, meta, inv, owner, () => {}), true);
	assert.deepEqual(marks, [[42, {...assignment,serverClosed:true}]]);
});

test("a lost cash movement acknowledgement checks the same identity before a second posting",async()=>{
 const {registerCash}=require("../../frontend/src/offline/terminal/cashMovement.mjs");
 const inv={assignment:{dedicated:true,marker:"A",state:"native"},revision:1};
 const store={inventory:async()=>inv,mark:async(revision,a)=>{assert.equal(revision,inv.revision++);inv.assignment=a;}};
 const args={store,meta:{opening:"O",companyCurrency:"PKR"},generate:()=>"original",check:()=>{},data:{operation:"post"}};
 await assert.rejects(registerCash({...args,call:async()=>{throw Error("timeout")}}));
 assert.equal(inv.assignment.cashPending,"native-original");
 const reply=await registerCash({...args,call:async req=>{
 assert.equal(req.operation,"check");
 return {id:req.request_id,opening:"O",mode:"Cash",currency:"PKR",name:"CM1",total:15};
 }});
 assert.equal(reply.name,"CM1");
 assert.equal(inv.assignment.cashPending,undefined);
 assert.equal(inv.assignment.cashMovement.total,15);
});

test("offline cash survives shift close and lost reply before server close", async () => {
	const {queueCash} = require("../../frontend/src/offline/terminal/cashMovement.mjs");
	const {scopeOf} = require("../../frontend/src/offline/terminal/handover.mjs");
	const {countSheet, commitShift, replayShifts} = require("../../frontend/src/offline/terminal/offlineShifts.mjs");
	const {pendingRecords} = require("../../frontend/src/offline/terminal/syncStatus.mjs");
	const policy = {expense:true, deposit:true, destination:"Office", accounts:["Fuel"], mode:"Cash", currency:"PKR", source:"Till", limit:5};
	const meta = {site:"S", user:"user", companyCurrency:"PKR", opening:"O", profile:{name:"P",company:"C",warehouse:"W"},
		cashiers:[],openingBalances:{Cash:10},bootstrap:{checkout:{precision:2,offline_cash:policy}}};
	let assignment = {dedicated:true, state:"native", marker:"M", terminal:"T",scope:scopeOf(meta)};
	let revision = 0;
	const store = {
		inventory:async () => ({revision,assignment,pending:0}),
		mark:async (rev,a) => { assert.equal(rev,revision++); assignment=JSON.parse(JSON.stringify(a)); }
	};
	const options = {store,meta,token:"signed",now:Date.now,generate:()=>String(revision),check:()=>{},current:{meta}};
	const post = (amount,kind="Expense") => queueCash({...options,data:{operation:"post", fields:{amount,kind,account:"Fuel",remarks:"Travel"}}});
	await assert.rejects(post(6),/amount/);
	await assert.rejects(post(0.001),/amount/);
	await post(3);
	await post(2,"Deposit");
	const preview = await countSheet({meta},await store.inventory());
	assert.equal(preview.rows[0].expected,5);
	await commitShift({...options,preview,counts:[5],access:{token:"signed"}});
	assert.equal(pendingRecords(await store.inventory()).total,3);
	const ids=[];
	const source = {site:"S",call:async (name,args) => {
		if(name==="user") return "user";
		if(name==="opening") return {csrf_token:"csrf"};
		if(name==="syncClose") {
			assert.equal(args.counted[0].amount,5);
			assert.deepEqual(ids,["native-0","native-0","native-1"]);
			return {finished:true,marker:"M",opening:"O"};
		}
		assert.equal(name,"registerCash");
		assert.equal(args.opening,"O");
		ids.push(args.request_id);
		if(ids.length===1) throw Error("lost reply");
		return {name:"M1",id:args.request_id,total:ids.length===2?3:5,currency:"PKR",mode:"Cash",opening:"O"};
	}};
	await assert.rejects(replayShifts({...options,source}),/lost reply/);
	assert.equal(assignment.queue[0].cashQueue.length,2);
	assert.equal((await replayShifts({...options,source})).state,"ready");
	assert.equal(pendingRecords(await store.inventory()).total,0);
});

test("prepared balances work on first offline use and a new book removes stale balances", async () => {
	const {prepareRewards,cardKey,availableReward}=require("../../frontend/src/offline/terminal/offlineBalances.mjs");
	const meta={register:"M",profile:{currency:"PKR"},opening:"O",bootstrap:{checkout:{precision:2}}};
	const call=async (op,{kind,salt,offset})=>({
		reservation:1,marker:"M",opening:"O", currency:"PKR", next:offset?null:100,
		rows:offset?[]:kind==="gift"?[{key:await cardKey(salt,"SECRET"),balance:30}]:[{key:"C",points:40,program:"P",factor:2}]
	});
	meta.rewardBook=JSON.parse(JSON.stringify(await prepareRewards(meta,call,"csrf",null,"salt")));
	assert.ok(!JSON.stringify(meta.rewardBook).includes("SECRET"));
	const args={meta,store:{},check:()=>{},sales:[],fields:{customer:"C",code:"secret"},now:Date.now};
	assert.equal((await availableReward({...args,kind:"gift"})).balance,30);
	assert.equal((await availableReward({...args,kind:"loyalty"})).points,40);
	meta.rewardBook.gift={};
	await assert.rejects(availableReward({...args,kind:"gift"}),/missing/);
});

test("funding needs a supervisor and is spendable offline once across a lost reply", async () => {
    const {queueFunding}=require("../../frontend/src/offline/terminal/cashMovement.mjs");
    const {availableReward}=require("../../frontend/src/offline/terminal/offlineBalances.mjs");
    const {scopeOf}=require("../../frontend/src/offline/terminal/handover.mjs");
    const {countSheet,replayShifts}=require("../../frontend/src/offline/terminal/offlineShifts.mjs");
    const meta={site:"S",user:"U",opening:"O",companyCurrency:"PKR",openingBalances:{Cash:10},cashiers:[],
        profile:{name:"P",company:"Co",currency:"PKR",warehouse:"W"},
        register:"M",rewardBook:{marker:"M",stamp:1,reservation:1,gift:{},salt:"s",posted:[]},bootstrap:{checkout:{precision:2,gift_funding:{mode:"Cash",currency:"PKR"}}}};
    let assignment={state:"native",scope:scopeOf(meta),dedicated:true,marker:"M",terminal:"T"},revision=0;
    const store={inventory:async()=>({assignment,revision}),mark:async(r,a)=>{
        assert.equal(r,revision++);assignment=JSON.parse(JSON.stringify(a));
    }};
    const access={token:"grant",supervisor:false};
    const args={store,meta,access,now:Date.now,generate:()=>crypto.randomUUID(),sales:[],check:()=>{}};
    const post=async(operation,code)=>queueFunding({...args,inv:await store.inventory(),data:{operation,code,amount:15}});
    await assert.rejects(post("Issue"),/Supervisor/);
    access.supervisor=true;
    const {code}=await post("Issue");
    await post("Top Up",code);
    const balance=async()=> (await availableReward({...args,kind:"gift",fields:{code,customer:"C"}})).balance;
    assert.equal(await balance(),30);
    assert.equal((await countSheet({meta},await store.inventory())).rows[0].expected,40);
    const ids=new Set();
    let fail=true;
    const source={site:"S",call:async(name,req)=>{
        if(name==="user")return "U";
        if(name==="opening")return {csrf_token:"csrf"};
        assert.equal(name,"fundGift");
        ids.add(req.request_id);
        if(fail){fail=false;throw Error("timeout");}
        return {opening:"O",id:req.request_id,amount:15,currency:"PKR"};
    }};
    const replay=()=>replayShifts({...args,current:{meta},source});
    await assert.rejects(replay(),/timeout/);
    assert.equal(await balance(),30);
    await replay();
    assert.equal(ids.size,2);
    assert.equal(await balance(),30);
    args.sales.push({data:{gift_card_redemptions:[{gift_card_code:code,amount:30}]},invoice:{posa_client_request_id:"sale"},journal:{state:"pending"}});
    assert.equal(await balance(),0);
});

test("unreserved and foreign balance caches cannot authorize offline spending",async()=>{
    const {availableReward,prepareRewards}=require("../../frontend/src/offline/terminal/offlineBalances.mjs");
    const meta={register:"A",opening:"O",profile:{currency:"PKR"},bootstrap:{checkout:{precision:2}}};
    const old={stamp:1,posted:[],data:{balance:80,points:20}};
    const store={inventory:async()=>({assignment:{state:"native",marker:"A"}}),balances:{load:async()=>old}};
    const args={meta,store,now:Date.now,check:()=>{},sales:[],fields:{customer:"C",code:"GC"}};
    for(const kind of ["gift","loyalty"]){
        delete meta.rewardBook;
        await assert.rejects(availableReward({...args,kind}),/reservations/);
        meta.rewardBook={reservation:1,marker:"B",gift:{},loyalty:{C:{points:20}}};
        await assert.rejects(availableReward({...args,kind}),/reservations/);
        meta.rewardBook={reservation:1,marker:"A",gift:{},loyalty:{},stamp:1,salt:"x"};
        await assert.rejects(availableReward({...args,kind}),/reserved elsewhere/);
        await assert.rejects(availableReward({...args,kind,online:async()=>({customer:"C",currency:"PKR",balance:10,points:20})}),/scope/);
    }
    await assert.rejects(prepareRewards(meta,async()=>({opening:"O",reservation:1,marker:"B",currency:"PKR",rows:[],next:null}),"csrf",null,"salt","token"),/Invalid/);
});

test("only an offline successor inherits the balance reservation after a device close",async()=>{
    const {commitShift}=require("../../frontend/src/offline/terminal/offlineShifts.mjs");
    const {availableReward}=require("../../frontend/src/offline/terminal/offlineBalances.mjs");
    const meta={site:"S",register:"A",user:"U",opening:"O",profile:{name:"P",currency:"PKR"},
        bootstrap:{checkout:{precision:2}},rewardBook:{reservation:1,marker:"A",stamp:1,posted:[],loyalty:{C:{currency:"PKR",points:10}}}};
    for(const rewardsReleased of [false,true]){
        let a={marker:"A",local:true,state:"web",rewardsReleased};
        const store={inventory:async()=>({assignment:a,revision:1}),mark:async(_,next)=>{a=next;}};
        const opts={store,now:Date.now,check:()=>{}};
        await commitShift({...opts,current:{meta},access:{token:"T"},generate:()=>crypto.randomUUID(),
            preview:{revision:1,opening:true,marker:"A",rows:[{mode:"Cash"}]},counts:[0]});
        const request=availableReward({...opts,meta:{...meta,register:a.marker},kind:"loyalty",fields:{customer:"C"},sales:[]});
        if(rewardsReleased)await assert.rejects(request,/reservations/);
        else assert.equal((await request).points,10);
    }
});
