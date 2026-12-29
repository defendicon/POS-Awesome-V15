const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { authorize, assetPath } = require("../boundary.cjs");
const { startup } = require("../storage.cjs");

function fresh(t) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "posa-pilot-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, "pilot.sqlite");
}

test("invalid preview cannot replace a good backup or advance launch count", async (t) => {
	const file = fresh(t);
	await startup(file);
	await startup(file);
	const db = new DatabaseSync(file);
	try {
		for (const invalid of [
			"{",
			"{}",
			JSON.stringify({
				item_code: "a",
				item_name: "name",
				rate: 1,
				currency: "PKR",
				secret: true,
			}),
			"x".repeat(4097),
		]) {
			db.prepare("UPDATE pilot SET preview=?").run(invalid);
			await assert.rejects(startup(file));
			assert.equal(
				db.prepare("SELECT launches FROM pilot").get().launches,
				2,
			);
			const copy = new DatabaseSync(file + ".backup", { readOnly: true });
			assert.equal(
				copy.prepare("SELECT launches FROM pilot").get().launches,
				1,
			);
			copy.close();
		}
	} finally {
		db.close();
	}
});

test("only the local main frame can read startup, with no arguments", () => {
	const mainFrame = { url: "posa://app/local.html" };
	const sender = { mainFrame };
	const event = { sender, senderFrame: mainFrame };
	assert.equal(authorize(sender, event, []), true);
	for (const bad of [
		{ ...event, sender: {} },
		{ ...event, senderFrame: { ...mainFrame } },
		{ ...event, senderFrame: null },
	])
		assert.equal(authorize(sender, bad, []), false);
	for (const payload of [
		null,
		"x".repeat(99999),
		{ sql: "SELECT 1" },
		{ site: "other" },
	])
		assert.equal(authorize(sender, event, [payload]), false);
	mainFrame.url = "https://app/local.html";
	assert.equal(authorize(sender, event, []), false);
});

test("only explicit assets are served", () => {
	const files = new Set(["local.html", "assets/main.js"]);
	assert.equal(
		assetPath("posa://app/assets/main.js", files),
		"assets/main.js",
	);
	for (const url of [
		"file:///local.html",
		"posa://other/local.html",
		"posa://app/../local.html",
		"posa://app/%2e%2e/main.js",
		"posa://app/assets/missing.js",
		"posa://app/package.json",
	])
		assert.equal(assetPath(url, files), null);
});

test("reopen preserves installation state and a consistent backup", async (t) => {
	const file = fresh(t);
	assert.deepEqual(await startup(file), { v: 1, launches: 1, preview: null });
	assert.equal((await startup(file)).launches, 2);
	const db = new DatabaseSync(file);
	assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
	db.close();
	const copy = new DatabaseSync(file + ".backup", { readOnly: true });
	assert.equal(copy.prepare("SELECT launches FROM pilot").get().launches, 1);
	copy.close();
});

test("a missing or empty database cannot overwrite a surviving backup", async (t) => {
	const file = fresh(t);
	await startup(file);
	await startup(file);
	const previous = fs.readFileSync(file + ".backup");
	fs.unlinkSync(file);
	await assert.rejects(startup(file), /recovery/);
	assert.equal(fs.existsSync(file), false);
	fs.writeFileSync(file, "");
	await assert.rejects(startup(file), /recovery/);
	assert.deepEqual(fs.readFileSync(file + ".backup"), previous);
});

test("migration upgrades a v1 terminal and retains its previous schema backup", async (t) => {
	const file = fresh(t);
	await startup(file);
	const db = new DatabaseSync(file);
	db.exec(
		"DROP TABLE storage_values;DELETE FROM migrations WHERE version=2; PRAGMA user_version=1",
	);
	db.close();
	assert.equal((await startup(file)).launches, 2);
	const copy = new DatabaseSync(file + ".backup", { readOnly: true });
	assert.equal(copy.prepare("PRAGMA user_version").get().user_version, 1);
	copy.close();
	const updated = new DatabaseSync(file);
	assert.equal(updated.prepare("PRAGMA user_version").get().user_version, 2);
	updated.exec("UPDATE migrations SET checksum='bad' WHERE version=2");
	updated.close();
	await assert.rejects(startup(file), /mismatch/);
});

test("SQLite rolls back both removal and insertion on failure", async (t) => {
	const { execute } = require("../values.cjs");
	const file = fresh(t);
	await startup(file);
	const commit = (put, remove = []) =>
		execute(file, "A", { v: 1, op: "commit", put, remove });
	commit([{ key: "old", value: 1 }]);
	const db = new DatabaseSync(file);
	db.exec(
		"CREATE TRIGGER reject_bad BEFORE INSERT ON storage_values WHEN new.key='bad' BEGIN SELECT RAISE(ABORT,'failed insert'); END",
	);
	db.close();
	assert.throws(
		() =>
			commit(
				[
					{ key: "ok", value: 2 },
					{ key: "bad", value: 3 },
				],
				["old"],
			),
		/failed insert/,
	);
	assert.deepEqual(
		execute(file, "A", { v: 1, op: "read", keys: ["old", "ok"] }).rows,
		[{ key: "old", value: 1 }],
	);
});

test("newer and damaged databases never reset", async (t) => {
	const file = fresh(t);
	const db = new DatabaseSync(file);
	db.exec("PRAGMA user_version=99");
	db.close();
	await assert.rejects(startup(file), /newer/);
	const bad = fresh(t);
	fs.writeFileSync(bad, "broken".repeat(80));
	await assert.rejects(startup(bad));
	assert.equal(fs.readFileSync(bad, "utf8"), "broken".repeat(80));
});

test("failed write rolls back without losing the last launch", async (t) => {
	const file = fresh(t);
	await startup(file);
	const db = new DatabaseSync(file);
	try {
		db.exec(
			"CREATE TRIGGER fail BEFORE UPDATE ON pilot BEGIN SELECT RAISE(ABORT,'simulated write failure'); END",
		);
		await assert.rejects(startup(file), /simulated write failure/);
		assert.equal(
			db.prepare("SELECT launches FROM pilot").get().launches,
			1,
		);
	} finally {
		db.close();
	}
});

test("a held write lock and interrupted migration leave original state intact", async (t) => {
	const file = fresh(t);
	await startup(file);
	const db = new DatabaseSync(file);
	try {
		db.exec("BEGIN IMMEDIATE");
		await assert.rejects(startup(file), /locked|busy/);
		db.exec("ROLLBACK");
		assert.equal(
			db.prepare("SELECT launches FROM pilot").get().launches,
			1,
		);
	} finally {
		db.close();
	}
	const conflict = fresh(t);
	const old = new DatabaseSync(conflict);
	old.exec("CREATE TABLE pilot(legacy TEXT)");
	await assert.rejects(startup(conflict));
	assert.equal(old.prepare("PRAGMA user_version").get().user_version, 0);
	old.close();
});

const { standalone } = require("../../frontend/src/offline/terminal/standalone.mjs");
const { localHost } = require("../standalone.cjs");
const config = {
	company: "Standalone test", warehouse: "Store", priceList: "Retail", currency: "pkr",
	customer: "Walk-In", bank: "Card", cash: "Cash", timezone: "Asia/Karachi", precision: 3,
};
const setup = {op: "setup", name: "Manager", pin: "483956", settings: config};

test("standalone uses a separate durable store, persists throttling and never grants cashier admin access", async t => {
	const file = fresh(t);
	const host = localHost(file, {
		isAsyncEncryptionAvailable: async () => true,
		encryptStringAsync: async value => Buffer.from(value),
		decryptStringAsync: async buffer => ({result: buffer.toString()}),
	});
	let now = 1;
	const restart = () => standalone({...host, now: () => now});
	let local = restart();
	const run = data => local.run(data);
	assert.equal((await run({op:"status"})).configured, false);
	await assert.rejects(run({...setup, pin:"100"}), /PIN/);
	await assert.rejects(run({...setup, settings:{...config, bank:"cash"}}), /different/);
	const admin = await run(setup);
	assert.equal(admin.settings.currency, "PKR");
	assert.equal(admin.account.role, "admin");
	assert.ok(!JSON.stringify(admin).includes("hash"));
	await assert.rejects(run(setup), /already/);
	await assert.rejects(run({op:"enable",id:admin.account.id,enabled:false}), /cashier/);
	const team = await run({op:"add", name:"Staff", role:"admin", pin:"134679"});
	const id = team.users[1].id;
	assert.equal(team.users[1].role, "cashier");
	await assert.rejects(run({op:"add", name:" STAFF ", pin:"134679"}), /already/);
	await run({op:"settings", settings:{...config, warehouse:"North"}});
	await run({op:"reset",id,pin:"432198"});
	await run({op:"enable",id,enabled:false});
	local = restart();
	assert.equal((await run({op:"status"})).users.length, 1);
	await assert.rejects(run({op:"unlock",id,pin:"432198"}), /enabled/);
	await run({op:"unlock",id:admin.account.id,pin:setup.pin});
	await run({op:"enable",id,enabled:true});
	await run({op:"lock"});
	for(let i=0;i<5;i++) await assert.rejects(run({op:"unlock",id,pin:"134679"}), /Incorrect/);
	local = restart();
	await assert.rejects(run({op:"unlock",id,pin:"432198"}), /minute/);
	now += 61000;
	const cashier = await run({op:"unlock",id,pin:"432198"});
	assert.equal(cashier.settings.warehouse, "North");
	assert.equal(cashier.companyId, admin.companyId);
	for(const op of ["add","settings","enable","reset","records","backup","drawer"]) await assert.rejects(run({op,role:"admin"}), /Administrator/);
	await run({op:"erp"});
	local = restart();
	assert.equal((await run({op:"status"})).local, false);
	await assert.rejects(run({op:"unlock",id,pin:"432198"}),/Select standalone/);
	await run({op:"local"});
	const row = await host.load();
	await assert.rejects(host.save(row.revision-1,row.value),/changed/);
	assert.ok(!JSON.stringify(row).includes("432198"));
});

test("mobile host can cancel an in-flight setup and fail closed on storage damage", async () => {
	let local;
	local = standalone({load:async()=>null, generate:()=> "user", createPin:async()=>local.lock(),
		save:()=>assert.fail("must not save after lock")});
	await assert.rejects(local.run(setup),/locked/);
	const damaged = standalone({load:async()=>({value:{version:99}})});
	await assert.rejects(damaged.run(setup), /recovery/);
});

test("standalone register validates batches, purchase conversion and immutable spending",async t=>{
 const host=localHost(fresh(t),{
 isAsyncEncryptionAvailable:async()=>true,
 encryptStringAsync:async value=>Buffer.from(value),
 decryptStringAsync:async buffer=>({result:buffer.toString()})
 });
 const {run}=standalone(host);
 const admin=await run(setup);
 let revision=0;
 async function add(kind,...rows){
 const book=await run({op:"records",revision,kind,rows});
 revision=book.revision;
 return book.entries.at(-1);
 }
 const item={name:"Tea",code:"001",unit:"Each",barcode:"00001"};
 await assert.rejects(add("Items",item,{...item,code:"002"}),/Duplicate barcode/);
 assert.equal((await run({op:"records"})).entries.length,0);
 await add("Items",item);
 await add("Units",{item:"001",unit:"Box",factor:"12",barcode:"012"});
 await add("Suppliers",{name:"Warehouse",code:"S"});
 await add("Customers",{name:"Ali",code:"C",list:"Trade"});
 await add("Prices",{list:"Trade",item:"001",unit:"Box",rate:"210"});
 const base={date:"2026-10-01",reference:"A",method:"Cash"};
 const purchase={...base,supplier:"S",item:"001",unit:"Box",quantity:"1.5",rate:"10.01",paid:"10"};
 const result=await add("Purchases",purchase);
 assert.equal(result.received,18);
 assert.equal(result.outstanding,5.015);
 await assert.rejects(add("Purchases",purchase),/Already/);
 await assert.rejects(add("Expenses",{...base,account:"Rent",amount:"-5"}),/amount/);
 await add("Expenses",{...base,account:"Rent",amount:"5"});
 await assert.rejects(run({op:"records",revision:0,kind:"Expenses",rows:[base]}),/Refresh/);
 const restarted=standalone(host);
 await restarted.run({op:"unlock",id:admin.account.id,pin:setup.pin});
 assert.equal((await restarted.run({op:"records"})).entries.length,7);
 const copy=await restarted.run({op:"backup"});
 const second=await restarted.run({op:"backup"});
 assert.notEqual(copy.path,second.path);
 const restored=standalone(localHost(copy.path,{
 isAsyncEncryptionAvailable:async()=>true,
 encryptStringAsync:async value=>Buffer.from(value),
 decryptStringAsync:async buffer=>({result:buffer.toString()})
 }));
 await restored.run({op:"unlock",id:admin.account.id,pin:setup.pin});
 assert.deepEqual(await restored.run({op:"records"}),await restarted.run({op:"records"}));
});

test("inventory replays old receipts once and validates whole purchase and adjustment batches", () => {
 const {inventory,applyRows}=require("../../frontend/src/offline/terminal/records.mjs");
 const state={id:"store",settings:{...config,allowNegativeStock:false}};
 const legacy={kind:"Purchases",item:"A",unit:"Box",reference:"old",date:"2026-02-01",supplier:"S",received:6};
 let book={revision:1,entries:[
 {kind:"Items",code:"A",unit:"Each"},{kind:"Items",code:"B",unit:"Each"},
 {kind:"Suppliers",code:"S"},{kind:"Units",item:"A",unit:"Box",factor:"12"},legacy]};
 function post(kind,...rows){book=applyRows(book,{kind,rows},state,{id:"admin"},1)}
 const summary=()=>inventory(book.entries).Inventory.map(r=>r.quantity);
 const first={date:"2026-01-01",item:"A",unit:"Each",quantity:"2",reference:"start"};
 assert.deepEqual(summary(),[6,0]);
 post("Opening",first);
 assert.throws(()=>post("Opening",{...first,reference:"again"}),/Already/);
 const line={...first,reference:"bill",supplier:"S",unit:"Box",date:"2026-03-01",rate:"3",method:"Cash",paid:"9"};
 const other={...line,item:"B",unit:"Each",rate:"4"};
 assert.throws(()=>post("Purchases",line,{...other,paid:"1"}),/Repeat/);
 assert.deepEqual(summary(),[8,0]);
 post("Purchases",line,other);
 assert.equal(book.entries.at(-2).invoiceTotal,14);
 assert.equal(book.entries.at(-2).outstanding,5);
 assert.equal(book.entries.at(-1).paid,"");
 assert.throws(()=>post("Purchases",line),/Already/);
 assert.deepEqual(summary(),[32,2]);
 const out={...first,direction:"Out",reason:"Damage",quantity:"3",reference:"D1"};
 assert.throws(()=>post("Adjustments",out),/Negative/);
 post("Adjustments",{...out,date:"2026-03-02"});
 post("Adjustments",{...out,direction:"In",reference:"D2",quantity:"0.125"});
 assert.deepEqual(summary(),[29.125,2]);
 assert.deepEqual(inventory(book.entries).Ledger.filter(x=>x.item==="A").map(x=>x.balance),[2,2.125,8.125,32.125,29.125]);
 assert.throws(()=>post("Adjustments",{...out,direction:"In",reference:"early",date:"2025-12-01"}),/Opening/);
});

test("local billing uses stored prices and atomic stock, payment and revision guards",()=>{
 const {bill,receiptText}=require("../../frontend/src/offline/terminal/billing.mjs");
 const {inventory}=require("../../frontend/src/offline/terminal/records.mjs");
 const state={id:"one",settings:config},user={id:"u",name:"Cashier",role:"cashier"};
 const book={revision:5,entries:[
 {kind:"Items",code:"A",unit:"Each",name:"Sample"},
 {kind:"Opening",item:"A",date:"2025-01-01",received:6},
 {kind:"Units",item:"A",unit:"Pack",factor:"3"},
 {kind:"Customers",code:"C",name:"Ali",list:"Trade"},
 {kind:"Prices",item:"A",unit:"Pack",list:"Trade",rate:"10"}]};
 const sale={lines:[{item:"A",unit:"Pack",quantity:"2",rate:"0"}],customer:"C",discount:"10",percent:true,tax:"5",cash:"20",bank:"8"};
 const post=(b,s)=>bill(b,{revision:5,sale:s},state,user,Date.UTC(2026,1,1));
 assert.throws(()=>post(book,{...sale,cash:"1"}),/short/);
 assert.throws(()=>post(book,{...sale,lines:[{...sale.lines[0],quantity:"3"}],cash:"100"}),/Negative/);
 const next=post(book,sale),r=next.entries.at(-1);
 assert.equal(r.total,18.9);
 assert.equal(r.change,9.1);
 assert.equal(inventory(next.entries).Inventory[0].quantity,0);
 assert.equal(inventory(book.entries).Inventory[0].quantity,6);
 assert.match(receiptText(r),/TOTAL 18.900/);
 assert.throws(()=>post(next,sale),/Register changed/);
 assert.equal(bill(next,{},state,{id:"other",role:"cashier"}).history.length,0);
});

test("partial returns reconcile original fractional tax, tender, discount and stock exactly once",()=>{
 const {bill}=require("../../frontend/src/offline/terminal/billing.mjs");
 const {inventory}=require("../../frontend/src/offline/terminal/records.mjs");
 const admin={id:"u",role:"admin",name:"Admin"}, state={settings:config,id:"company"};
 const receipt={kind:"Sale",date:"2025-01-01",reference:"S-5",precision:3,lines:[{item:"A",quantity:3,received:6,amount:20}],gross:20,discount:1,tax:0.777,total:19.777,bank:9.5};
 let book={revision:5,entries:[{kind:"Items",code:"A",unit:"Each"},{kind:"Opening",date:receipt.date,item:"A",received:6},receipt]};
 const post=(user=admin)=>bill(book,{revision:book.revision,refund:{original:"S-5",reason:"Damage",quantities:["1"]}},state,user,Date.UTC(2026,2,1));
 assert.throws(()=>post({...admin,role:"cashier"}),/Administrator/);
 for(let i=0;i<3;i++)book=post();
 assert.throws(()=>post(),/remaining/);
 for(const field of ["gross","discount","tax","total","bank"]){
 const refunded=book.entries.slice(3).reduce((sum,r)=>sum+Math.round(r[field]*1000),0);
 assert.equal(refunded,Math.round(receipt[field]*1000));
 }
 assert.equal(inventory(book.entries).Inventory[0].quantity,6);
});

test("reports reconcile payments with split refunds, expenses and multi-line supplier invoices",()=>{
 const {summary}=require("../../frontend/src/offline/terminal/billing.mjs");
 const date="2026-03-01",sale={kind:"Sale",date,total:50,due:30,bank:20,cash:100,change:70,cashMethod:"Cash",bankMethod:"Card",tax:5,discount:2};
 const data=[sale,{...sale,kind:"Return",total:25,due:15,bank:10,tax:2.5,discount:1},
 {date,kind:"Purchases",total:6,invoiceTotal:10,paid:"7",outstanding:3,method:"Cash"},
 {date,kind:"Purchases",total:4,paid:"",method:"Cash"},
 {date,kind:"Expenses",amount:"1.2",method:"Card"},
 {date:"2026-03-02",kind:"Expenses",amount:"1",method:"Card"}];
 const report=summary(data,2,date,date);
 assert.equal(report.totals["Net payments"],16.8);
 assert.equal(report.totals["Net tax"],2.5);
 assert.equal(report.totals.Purchases,10);
 assert.equal(report.rows.length,4);
 assert.deepEqual(report.methods,[{method:"Cash",amount:8},{method:"Card",amount:8.8}]);
});

test("local drawer excludes earlier entries, guards stale closes and records differences",()=>{
 const {drawer,postDrawer}=require("../../frontend/src/offline/terminal/billing.mjs");
 const state={settings:config,id:"c"},user={id:"admin",name:"manager"};
 const expense={kind:"Expenses",date:"2026-03-01",method:"Cash",amount:"12"};
 let book={revision:1,entries:[expense]};
 const post=data=>postDrawer(book,{revision:book.revision,...data},state,user,Date.UTC(2026,2,1));
 book=post({action:"Open",amount:"100"});
 book.entries.push(expense,{...expense,method:"Card"});
 assert.equal(drawer(book,config).expected,88);
 const close={action:"Close",amount:"87"};
 assert.throws(()=>post(close),/Explain/);
 assert.throws(()=>post({...close,revision:0}),/Refresh/);
 book=post({...close,notes:"Count variance"});
 assert.equal(drawer(book,config).history[0].difference,-1);
 assert.throws(()=>post(close),/current shift/);
});

test("portable backup moves between unrelated protected profiles and rejects corruption and overwrite", async t=>{
 const source=fresh(t),destination=fresh(t);
 const protect=prefix=>({
 isAsyncEncryptionAvailable:async()=>true,
 encryptStringAsync:async text=>Buffer.from(prefix+text),
 decryptStringAsync:async cipher=>{
 const text=cipher.toString();
 assert.ok(text.startsWith(prefix));
 return {result:text.slice(prefix.length)};
 }
 });
 let file,approve=false;
 const picker={directory:async()=>path.dirname(source),file:async()=>file,confirm:async info=>{
 assert.equal(info.company,config.company);
 assert.equal(info.count,3);
 return approve;
 }};
 const old=standalone(localHost(source,protect("old:"),picker));
 const admin=await old.run(setup);
 const team=await old.run({op:"add",name:"Clerk",pin:"617253"});
 await old.run({op:"records",kind:"Items",revision:0,rows:[{code:"1",name:"Confidential item",unit:"Each"}]});
 await old.run({op:"records",kind:"Opening",revision:1,rows:[{reference:"start",date:"2026-01-01",item:"1",unit:"Each",quantity:"25"}]});
 await old.run({op:"drawer",action:"Open",revision:2,amount:"110"});
 const expected=await old.run({op:"records"});
 const password="portable test passphrase";
 const restore={op:"importPortable",password};
 const copy=await old.run({op:"exportPortable",password});
 file=copy.path;
 const bytes=fs.readFileSync(file);
 for(const s of [password,config.company,"Confidential item","617253"])assert.ok(!bytes.includes(s));
 const next=()=>standalone(localHost(destination,protect("new:"),picker));
 const freshStore=next();
 await assert.rejects(freshStore.run({...restore,password:"wrong recovery password"}),/Wrong recovery/);
 file=copy.path+".broken";
 bytes[bytes.length-1]^=1;
 fs.writeFileSync(file,bytes);
 await assert.rejects(freshStore.run(restore),/damaged/);
 file=copy.path;
 assert.equal((await freshStore.run(restore)).cancelled,true);
 assert.equal((await freshStore.run({op:"status"})).configured,false);
 approve=true;
 assert.equal((await freshStore.run(restore)).restored,true);
 await assert.rejects(freshStore.run(restore),/empty workspace/);
 const restart=next();
 await restart.run({op:"unlock",id:admin.account.id,pin:setup.pin});
 assert.deepEqual(await restart.run({op:"records"}),expected);
 assert.equal((await restart.run({op:"drawer"})).expected,110);
 await restart.run({op:"lock"});
 await restart.run({op:"unlock",id:team.users[1].id,pin:"617253"});
 await assert.rejects(restart.run({op:"exportPortable",password}),/Administrator/);
});

test("optional ERPNext bridge keeps PINs local and reconciles retry after lost response",async t=>{
 const host=localHost(fresh(t),{
 isAsyncEncryptionAvailable:async()=>true,
 encryptStringAsync:async value=>Buffer.from(value),
 decryptStringAsync:async buffer=>({result:buffer.toString()})
 });
 let lost=true,closed=0;
 const received=new Map();
 const target={profile:"Retail",company:"Company",currency:"PKR",payments:["Cash","Bank"]};
 const {run}=standalone({...host,connectERP:async site=>({site,clear:async()=>closed++,call:async(op,args,token)=>{
 if(op==="standaloneProfile")return {target,token:"token"};
 assert.equal(token,"token");
 assert.equal(op,"standaloneBatch");
 assert.ok(!JSON.stringify(args).includes('"pin":'));
 assert.ok(!JSON.stringify(args).includes(setup.pin));
 const counts={created:0,unchanged:0,updated:0};
 for(const row of args.rows){
 const id=row.code||row.id;
 if(received.has(id))counts.unchanged++;
 else counts.created++;
 received.set(id,row);
 }
 if(lost){lost=false;throw Error("reply lost")}
 return {accepted:args.rows.length,source:args.source,version:args.version,counts}
 }})});
 await run(setup);
 await run({op:"records",kind:"Items",revision:0,rows:Array.from({length:104},(_,i)=>({name:"Tea",code:"A"+i,unit:"Each"}))});
 const inspect={op:"erpInspect",site:"https://example.test",profile:"Retail"};
 await run(inspect);
 const push={op:"erpPush",cash:"Cash",bank:"Bank",customer:"Walk-In"};
 await assert.rejects(run(push),/Sync stopped/);
 assert.equal(received.size,100);
 const result=await run(push);
 assert.equal(received.size,105);
 assert.deepEqual(result.counts,{created:5,updated:0,unchanged:100});
 await assert.rejects(run({...inspect,site:"https://other.test"}),/linked/);
 assert.equal(closed,2);
 await run({op:"lock"});
 await assert.rejects(run(push),/Administrator/);
});

test("incremental sync stages only edits and retries uncertain posting once",async()=>{
 const {erpLink}=require("../../frontend/src/offline/terminal/erpLink.mjs");
 const target={profile:"Retail",company:"A",currency:"pkr",payments:["Cash","Bank"]};
 const staged=[],docs=new Map();
 let lost=true,attempts=0;
 const link=erpLink(async()=>({site:"https://example.test",clear:async()=>{},call:async(op,a)=>{
 if(op==="standaloneProfile")return {target,token:"csrf"};
 if(op==="standaloneBatch"){
 staged.push(a.rows.length);
 return {accepted:a.rows.length,source:a.source,version:a.version,counts:{created:a.rows.length,updated:0,unchanged:0}};
 }
 assert.equal(op,"standalonePost"); attempts++;
 if(!docs.has(a.record.reference))docs.set(a.record.reference,"INV-1");
 if(lost){lost=false;throw Error("timeout")}
 return {source:a.source,document:docs.get(a.record.reference),reference:a.record.reference};
 }}));
 const state={settings:config,users:[],id:"one"};
 const book={entries:[{kind:"Sale",reference:"S-1"},{kind:"Items",name:"Tea",code:"A"}],revision:1};
 const data={profile:"Retail",cash:"Cash",bank:"Bank",customer:"Guest"};
 await link.inspect(data,state,()=>{});
 const sync=()=>link.push(data,state,book,3,()=>{},async()=>{});
 await sync();assert.equal(attempts,0);
 data.automatic=true;
 await assert.rejects(sync(),/paused/);
 await sync();
 book.entries[1].name="Milk";
 await sync();
 assert.deepEqual(staged,[2,0,0,1]);
 assert.equal(docs.size,1);
 assert.equal(attempts,2);
});

test("ERPNext changes update linked masters and balances once without stock echo",()=>{
 const {mergeRemote}=require("../../frontend/src/offline/terminal/erpDelta.mjs");
 const {recordsForERP}=require("../../frontend/src/offline/terminal/erpLink.mjs");
 const {inventory}=require("../../frontend/src/offline/terminal/records.mjs");
 const book={company:"test",revision:11,entries:[
 {kind:"Items",code:"A",unit:"Each",name:"Old"},
 {kind:"Opening",item:"A",received:5,date:"2025-01-01"},
 {kind:"Customers",code:"C",name:"Guest"},
 {kind:"Suppliers",code:"S",name:"Supplier"}]};
 const changes=[{kind:"Items",code:"A",value:"Tea",unit:"Each"},
 {kind:"Prices",code:"A",value:"10.5",unit:"Each"},
 {kind:"Stock",code:"A",value:"3.25",stamp:"2026-01-01"},
 {kind:"Customers",code:"C",value:"New"},
 {kind:"Suppliers",code:"S",value:"Supplier",disabled:1}];
 const next=mergeRemote(book,config,changes,true);
 assert.equal(next.changed,5);
 assert.equal(next.book.entries[0].name,"Tea");
 assert.equal(next.book.entries[3].erpDisabled,true);
 assert.equal(next.book.entries[4].rate,"10.500");
 assert.equal(inventory(next.book.entries).Inventory[0].quantity,3.25);
 assert.equal(recordsForERP(next.book,[]).some(r=>r.origin==="ERPNext"),false);
 assert.equal(mergeRemote(next.book,config,changes,true).changed,0);
 assert.throws(()=>mergeRemote(book,config,changes,false),/stock/);
 assert.equal(book.entries[0].name,"Old");
});

test("download cursor waits for all pages and SQLite persistence",async()=>{
 const {erpLink}=require("../../frontend/src/offline/terminal/erpLink.mjs");
 const target={profile:"Retail",company:"A",currency:"pkr",payments:["Cash","Bank"]};
 const book={revision:2,entries:[{kind:"Items",code:"A",unit:"Each",name:"Old"}]};
 const state={id:"store",users:[],settings:config};
 let fail=true,saves=0;
 const link=erpLink(async()=>({site:"https://example.test",clear:async()=>{},call:async(op,a)=>{
 if(op==="standaloneProfile")return {target,token:"t"};
 if(op==="standaloneBatch")return {source:a.source,version:a.version,accepted:a.rows.length,counts:{created:a.rows.length,updated:0,unchanged:0}};
 if(!a.cursor.key)return {source:a.source,rows:[{kind:"Items",code:"A",value:"New",unit:"Each"}],more:true,cursor:{key:"a"}};
 if(fail)throw Error("timeout");
 return {source:a.source,rows:[],more:false,cursor:{key:"b"}};
 }}));
 const data={profile:"Retail",cash:"Cash",bank:"Bank",customer:"Guest",pull:true};
 await link.inspect(data,state,()=>{});
 const run=()=>link.push(data,state,book,4,()=>{},async()=>{},async next=>{assert.equal(next.entries[0].name,"New");saves++});
 await assert.rejects(run(),/Download failed/);
 assert.equal(saves,0);
 assert.deepEqual(state.erp.cursors,{});
 fail=false;
 await run();
 assert.equal(saves,1);
 assert.equal(state.erp.cursors.masters.key,"b");
});

test("background survives network loss, guards account and scope, and cancels late work",async()=>{
 const {erpBackground}=require("../../frontend/src/offline/terminal/erpBackground.mjs");
 const target={company:"Store",profile:"Retail",currency:"pkr",payments:["Cash","Card"]};
 const mapping={local:config,cash:"Cash",bank:"Card",customer:"Guest"};
 const saved={expires:9999,site:"https://example.test",user:"admin",scope:{target,mapping,automatic:false,pull:true,company:"one"}};
 const value={id:"one",users:[],settings:config,erp:{target,mapping,site:saved.site,automatic:false}};
 let enabled=true,offline=true,writes=0,delay=0,closed=0,account="admin",pause=false;
 const bg=erpBackground({enabled:()=>enabled,now:()=>100,read:async()=>saved,
 schedule:(_,ms)=>{delay=ms},cancel:()=>{},forget:async()=>{enabled=false},
 store:{load:async()=>({revision:1,value:structuredClone(value)}),readBook:async()=>({entries:[],revision:1}),
 save:async()=>{writes++},writeBook:async()=>assert.fail("unexpected write")},
 restore:async()=>({site:saved.site,clear:async()=>closed++,call:async(op,a)=>{
 if(offline)throw Error("offline");
 if(op==="user")return account;
 if(op==="standaloneProfile")return {target,token:"csrf"};
 if(op==="standaloneBatch")return {source:a.source,version:a.version,accepted:0,counts:{created:0,updated:0,unchanged:0}};
 assert.equal(op,"standaloneChanges");
 if(pause)bg.pause();
 return {source:a.source,more:false,cursor:{},rows:[]}
 }})});
 await bg.run();assert.equal(bg.status().state,"retrying");assert.equal(delay,10000);
 offline=false;await bg.run();assert.equal(writes,1);assert.equal(delay,60000);
 pause=true;await bg.run();assert.equal(writes,1);bg.resume();pause=false;
 account="other";await bg.run();assert.equal(writes,1);
 assert.equal(closed,4);
 saved.scope.company="other";await bg.run();assert.equal(bg.status().state,"review");
 saved.expires=90;await bg.run();assert.equal(bg.status().state,"expired");
 await bg.disable();assert.equal(bg.status().state,"off");
 bg.stop();await bg.run();assert.equal(writes,1);
});

test("standalone sync history is bounded and survives restart without customer or credential data",t=>{
 const path=fresh(t);
 const first=localHost(path,{});
 for(let i=1;i<=102;i++)first.logSync({state:i%2?"synced":"retrying",checked:i,uploaded:i,downloaded:2,secret:"sensitive"});
 const rows=localHost(path,{}).syncHistory();
 assert.equal(rows.length,100);
 assert.equal(rows.at(-1).checked,3);
 assert.equal(rows[0].state,"retrying");
 assert.equal(rows[1].uploaded,101);
 assert.ok(!fs.readFileSync(path).includes("sensitive"));
});

test("accounting reconciliation is read-only and reports mismatches across pages",async()=>{
 const {erpLink}=require("../../frontend/src/offline/terminal/erpLink.mjs");
 const target={profile:"Shop",currency:"PKR",company:"A",payments:["Cash"]};
 const state={id:"one",settings:{currency:"PKR"},erp:{site:"https://example.test",target}};
 const link=erpLink(async site=>({site,clear:async()=>{},call:async(op,data)=>{
 if(op==="standaloneProfile")return {target,token:"fixture"};
 assert.equal(op,"standaloneAudit");
 assert.ok(data.rows.length<=50);
 return {source:"one",results:data.rows.map(({kind,reference})=>({kind,reference,status:reference==="50"?"Draft":"Matched"}))};
 }}));
 await link.inspect({site:state.erp.site,profile:"Shop"},state,()=>{});
 const report=await link.audit(state,{entries:Array.from({length:51},(_,i)=>({kind:"Sale",reference:String(i)}))},()=>{});
 assert.equal(report.ledger,false);
 assert.equal(report.matched,50);
 assert.equal(report.issues[0].reference,"50");
});

test("indexed standalone prices preserve quote totals and barcode UOM",()=>{
 const {catalogue,quote}=require("../../frontend/src/offline/terminal/billing.mjs");
 const cfg={priceList:"Retail",precision:2};
 const cat=catalogue([{kind:"Items",code:"A",unit:"Each",barcode:"001",name:"Tea"},
 {kind:"Prices",item:"A",unit:"Each",rate:"5",list:"Retail"}],cfg,"",[]);
 const input={lines:[{item:"a",unit:"Each",quantity:"2"}],tax:"1",discount:"0",bank:"0",cash:""};
 assert.equal(cat.byBarcode.get("001").unit,"Each");
 assert.deepEqual(quote(cat,cfg,input),quote({...cat,byUnit:null},cfg,input));
});

test("idle worker still polls remote changes and invalidates uploads on staff and book changes",async()=>{
 const {erpLink}=require("../../frontend/src/offline/terminal/erpLink.mjs");
 const target={profile:"Retail",company:"A",currency:"pkr",payments:["Cash","Bank"]};
 const state={id:"store",users:[],settings:config};
 let scans=0,polls=0,uploads=0;
 const book={revision:1,get entries(){scans++;return [{kind:"Items",code:"A",name:String(this.revision)}]}};
 const link=erpLink(async()=>({site:"https://example.test",clear:async()=>{},call:async(op,a)=>{
 if(op==="standaloneProfile")return {target,token:"t"};
 if(op==="standaloneBatch"){
 uploads+=a.rows.length;
 return {source:a.source,version:a.version,accepted:a.rows.length,counts:{created:a.rows.length,updated:0,unchanged:0}};
 }
 assert.equal(op,"standaloneChanges");polls++;
 return {source:a.source,rows:[],more:false,cursor:{key:String(polls)}};
 }}));
 const data={profile:"Retail",cash:"Cash",bank:"Bank",customer:"Guest",pull:true};
 await link.inspect(data,state,()=>{});
 const run=()=>link.push(data,state,book,4,()=>{},async()=>{},async()=>assert.fail(),true);
 await run();await run();
 assert.equal(scans,1);assert.equal(polls,2);assert.equal(state.erp.pull,true);
 state.users.push({id:"manager",enabled:true});await run();
 book.revision++;await run();
 assert.equal(scans,3);assert.equal(uploads,3);assert.equal(polls,4);
});

test("company trial balance rejects a foreign company and invalid dates",async()=>{
 const {erpLink}=require("../../frontend/src/offline/terminal/erpLink.mjs");
 const target={profile:"Shop",currency:"PKR",company:"A",payments:["Cash"]};
 const state={settings:{currency:"PKR"},erp:{site:"https://example.test",target}};
 const period={start:"2026-01-01",end:"2026-01-31"};
 let company="B";
 const link=erpLink(async site=>({site,clear:async()=>{},call:async(op,data)=>{
 if(op==="standaloneProfile")return {target,token:"fixture"};
 assert.equal(op,"standaloneTrial");
 assert.deepEqual(data,{...period,profile:"Shop"});
 return {...period,company,currency:"PKR",accounts:[],issues:[],totals:Array(6).fill("0"),balanced:false};
 }}));
 await link.inspect({site:state.erp.site,profile:"Shop"},state,()=>{});
 await assert.rejects(link.trial(state,period,()=>{}),/Invalid trial/);
 await assert.rejects(link.trial(state,{...period,start:"2027-01-01"},()=>{}),/dates/);
 company="A";
 assert.equal((await link.trial(state,period,()=>{})).balanced,false);
});

test("new Windows workspaces and portable restores stay empty until protection is durable", async t=>{
 const storage=localHost(fresh(t),{
 isAsyncEncryptionAvailable:async()=>true,
 encryptStringAsync:async text=>Buffer.from(text),
 decryptStringAsync:async cipher=>({result:cipher.toString()})
 },null,async()=>{throw Error("not ready")});
 await assert.rejects(storage.save(0,{id:"new"}),/not ready/);
 assert.ok(!(await storage.load()));
 await assert.rejects(storage.restoreEmpty({revision:1},{company:"new",revision:0},()=>{}),/not ready/);
 assert.ok(!(await storage.load()));
});

test("large checkout uses customer prices, mixed case UOM and complete stock validation",()=>{
 const {bill}=require("../../frontend/src/offline/terminal/billing.mjs");
 const entries=Array.from({length:10000},(_,i)=>({kind:"Items",code:"A"+i,unit:"Each",name:"Tea"}));
 entries.push({kind:"Customers",code:"C",name:"Buyer",list:"Trade"},
 {kind:"Units",item:"A9999",unit:"Box",factor:"2"},
 {kind:"Prices",item:"A9999",unit:"Box",list:"Retail",rate:"100"},
 {kind:"Prices",item:"A9999",unit:"Box",list:"Trade",rate:"7"},
 {kind:"Opening",date:"2025-01-01",item:"A9999",received:2});
 const sale={lines:[{item:"a9999",unit:"BOX",quantity:"1",rate:"1"}],customer:"C",discount:"0",tax:"0",bank:"0",cash:""};
 const post=(book)=>bill(book,{revision:book.revision,sale},{id:"qa",settings:config},{id:"qa"},Date.UTC(2026,2,1));
 const first=post({entries,revision:1});
 assert.equal(first.entries.at(-1).total,7);
 assert.throws(()=>post(first),/Negative stock/);
 entries[9999].erpDisabled=true;
 assert.throws(()=>post({entries,revision:1}),/Check item/);
});

test("large SQLite books append bounded receipts, verify backups and reject stale writes and lost snapshots", async t=>{
 const file=fresh(t);
 const open=path=>localHost(path,{
  isAsyncEncryptionAvailable:async()=>true,
  encryptStringAsync:async text=>Buffer.from(text),
  decryptStringAsync:async cipher=>({result:cipher.toString()})
 });
 const host=open(file), company="test", check=()=>{};
 await host.save(0,{id:company});
 await host.readBook(company);
 await host.writeBook({company,revision:1,entries:[{kind:"Items",name:"x".repeat(300000)}]},check);
 const append=async book=>host.writeBook({company,revision:book.revision+1,
 entries:[...book.entries,{kind:"Sale",reference:"S"+book.revision}]},check,book);
 const stale=await host.readBook(company);
 await append(stale);
 await assert.rejects(append(stale),/Reload/);
 await assert.rejects(host.writeBook({...stale,revision:2},check),/Reload/);
 const copy=host.backup(company,1,2);
 assert.equal((await open(copy.path).readBook(company)).entries[1].reference,"S1");
 const db=new DatabaseSync(file);
 try {
 const size=()=>db.prepare("SELECT length(cipher) AS size FROM local_book WHERE company=?").get(company).size;
 assert.ok(size()<1024);
 for(let i=0;i<128;i++)await append(await host.readBook(company));
 assert.ok(size()>300000);
 const book=await host.readBook(company);
 assert.equal(book.entries.length,130);
 assert.equal(book.entries.at(-1).reference,"S129");
 await append(book);
 const pending=await host.readBook(company);
 db.exec("DELETE FROM local_book WHERE company='snapshot:test'");
 await assert.rejects(host.readBook(company),/chain/);
 await assert.rejects(append(pending),/Reload/);
 } finally {db.close();}
});

test("large active register moves to a new profile via portable backup with receipt tail",async t=>{
 const file=fresh(t),dest=fresh(t);
 const protect=prefix=>({
 isAsyncEncryptionAvailable:async()=>true,
 encryptStringAsync:async text=>Buffer.from(prefix+text),
 decryptStringAsync:async cipher=>{
 const data=cipher.toString();assert.ok(data.startsWith(prefix));
 return {result:data.slice(prefix.length)};
 }});
 let portable;
 const picker={directory:async()=>path.dirname(file),file:async()=>portable,confirm:async()=>true};
 const source=standalone(localHost(file,protect("source:"),picker));
 const admin=await source.run(setup);
 const add=(revision,kind,rows)=>source.run({op:"records",revision,kind,rows});
 await add(0,"Items",Array.from({length:4000},(_,i)=>({code:"A"+i,name:"Dummy Product "+i,unit:"Each"})));
 await add(1,"Prices",[{list:"Retail",item:"A0",unit:"Each",rate:"12.50"}]);
 await add(2,"Opening",[{reference:"START",date:"2025-01-01",item:"A0",unit:"Each",quantity:"3"}]);
 await source.run({op:"drawer",action:"Open",amount:"100",revision:3});
 const sale={lines:[{item:"A0",unit:"Each",quantity:"2"}],customer:"",tax:"0",discount:"0",cash:"",bank:"5"};
 const {receipt}=await source.run({op:"billing",revision:4,sale});
 const password="portable QA recovery";
 portable=(await source.run({op:"exportPortable",password})).path;
 const target=standalone(localHost(dest,protect("replacement:"),picker));
 await target.run({op:"importPortable",password});
 await target.run({op:"unlock",id:admin.account.id,pin:setup.pin});
 const history=await target.run({op:"billing"});
 assert.deepEqual(history.history,[receipt]);
 assert.equal(history.balances.find(r=>r.item==="A0").quantity,1);
 assert.equal((await target.run({op:"drawer"})).expected,120);
 await target.run({op:"billing",revision:5,refund:{original:receipt.reference,reason:"QA",quantities:["2"]}});
 assert.equal((await target.run({op:"drawer"})).expected,100);
});

test("interrupted snapshot rotation rolls back and concurrent checkouts have one winner",async t=>{
 const file=fresh(t);
 const protect={
 isAsyncEncryptionAvailable:async()=>true,
 encryptStringAsync:async text=>Buffer.from(text),
 decryptStringAsync:async cipher=>({result:cipher.toString()})
 };
 const writer=localHost(file,protect), competitor=localHost(file,protect), check=()=>{};
 await writer.readBook("QA");
 const initial={company:"QA",revision:1,entries:[{kind:"Items",name:"T".repeat(270000)}]};
 await writer.writeBook(initial,check);
 const first=await writer.readBook("QA"), other=await competitor.readBook("QA");
 const append=(host,book,id)=>host.writeBook({company:"QA",revision:2,
 entries:[...book.entries,{kind:"Sale",reference:id}]},check,book);
 const db=new DatabaseSync(file);
 try{
 db.exec("CREATE TRIGGER fail_book BEFORE UPDATE ON local_book BEGIN SELECT RAISE(ABORT,'simulated write failure'); END");
 await assert.rejects(append(writer,first,"failed"),/simulated/);
 assert.equal(db.prepare("SELECT count(*) AS n FROM local_book").get().n,1);
 assert.deepEqual(await competitor.readBook("QA"),initial);
 db.exec("DROP TRIGGER fail_book");
 const results=await Promise.allSettled([append(writer,first,"A"),append(competitor,other,"B")]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.match(results.find(x=>x.status==="rejected").reason.message,/Reload/);
 const recovered=await writer.readBook("QA");
 assert.equal(recovered.revision,2);
 assert.equal(recovered.entries.length,2);
 assert.ok(["A","B"].includes(recovered.entries[1].reference));
 db.exec("CREATE TRIGGER fail_merge BEFORE UPDATE ON local_book BEGIN SELECT RAISE(ABORT,'simulated merge failure'); END");
 await assert.rejects(writer.writeBook({...recovered,revision:3},check),/simulated/);
 assert.deepEqual(await competitor.readBook("QA"),recovered);
 assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
 }finally{db.close();}
});

test("500 line checkout and two refunds reconcile fractional stock, tax and split payment",()=>{
 const {bill,summary}=require("../../frontend/src/offline/terminal/billing.mjs");
 const {inventory}=require("../../frontend/src/offline/terminal/records.mjs");
 const user={id:"qa",name:"Manager",role:"admin"}, state={settings:config,id:"QA"};
 const entries=[],lines=[];
 for(let i=0;i<500;i++){
 const item="QA"+i;
 entries.push({kind:"Items",code:item,unit:"Kg",name:item},
 {kind:"Prices",item,unit:"Kg",list:"Retail",rate:"10.125"},
 {kind:"Opening",date:"2026-01-01",received:1,item});
 lines.push({item,unit:"Kg",quantity:"0.75"});
 }
 const sale={lines,customer:"",discount:"7.5",percent:true,tax:"18",cash:"",bank:"300"};
 let book={revision:1,entries};
 const post=data=>bill(book,{revision:book.revision,...data},state,user,Date.UTC(2026,2,1));
 assert.throws(()=>post({sale:{...sale,lines:[...lines,lines[0]]}}),/500/);
 book=post({sale});
 const receipt=book.entries.at(-1);
 assert.ok(inventory(book.entries).Inventory.every(r=>r.quantity===0.25));
 for(const qty of ["0.25","0.5"]){
 book=post({refund:{original:receipt.reference,reason:"QA",quantities:lines.map(()=>qty)}});
 }
 assert.ok(inventory(book.entries).Inventory.every(r=>r.quantity===1));
 const report=summary(book.entries,3);
 assert.equal(report.totals["Net payments"],0);
 assert.equal(report.totals["Net tax"],0);
 assert.equal(report.totals["Net discount"],0);
 assert.ok(report.methods.every(m=>m.amount===0));
});

test("erase store wipes workspace and book so setup starts fresh", async t => {
	const file = fresh(t);
	const host = localHost(file, {
		isAsyncEncryptionAvailable: async () => true,
		encryptStringAsync: async value => Buffer.from(value),
		decryptStringAsync: async buffer => ({result: buffer.toString()}),
	});
	const {run} = standalone(host);
	await run(setup);
	const seeded = await run({op: "sampleData"});
	assert.equal(seeded.counts.Items, 24);
	await assert.rejects(
		run({op: "eraseStore", companyName: config.company, pin: "000000"}),
		/Incorrect admin PIN/,
	);
	const erased = await run({
		op: "eraseStore",
		companyName: config.company,
		pin: setup.pin,
	});
	assert.equal(erased.erased, true);
	assert.equal((await run({op: "status"})).configured, false);
	const db = new DatabaseSync(file, {readOnly: true});
	try {
		assert.equal(db.prepare("SELECT COUNT(*) n FROM workspace").get().n, 0);
		assert.equal(db.prepare("SELECT COUNT(*) n FROM local_book").get().n, 0);
	} finally {
		db.close();
	}
	const again = await run(setup);
	assert.equal(again.account.role, "admin");
});

test("scheduled backup writes portable or encrypted copy to chosen folder with retention", async t => {
	const file = fresh(t);
	const dir = path.dirname(file);
	const folder = path.join(dir, "cloud");
	fs.mkdirSync(folder);
	const protect = {
		isAsyncEncryptionAvailable: async () => true,
		encryptStringAsync: async value => Buffer.from("enc:" + value),
		decryptStringAsync: async buffer => ({ result: buffer.toString().slice(4) }),
	};
	const picker = { directory: async () => folder, file: async () => null, confirm: async () => true };
	const local = standalone(localHost(file, protect, picker));
	const run = data => local.run(data);
	await run(setup);
	// No folder yet: forcing a backup explains what to do.
	await assert.rejects(run({ op: "scheduledBackup", force: true }), /Choose a backup folder/);
	await run({ op: "chooseBackupFolder" });
	let status = await run({ op: "backupStatus" });
	assert.equal(status.folder, folder);
	assert.equal(status.passwordSet, false);
	// Without a password: encrypted SQLite copy for this profile.
	let result = await run({ op: "scheduledBackup", force: true });
	assert.equal(result.kind, "sqlite");
	assert.match(path.basename(result.path), /^POS-auto-.*\.backup$/);
	assert.ok(fs.existsSync(result.path));
	// With a password: portable backup, password never in the payload.
	await assert.rejects(run({ op: "setBackupPassword", password: "short" }), /12/);
	await run({ op: "setBackupPassword", password: "correct horse battery" });
	result = await run({ op: "scheduledBackup", force: true });
	assert.equal(result.kind, "portable");
	assert.match(path.basename(result.path), /^POS-auto-.*\.posabackup$/);
	const { decode } = require("../portable.cjs");
	const payload = await decode(fs.readFileSync(result.path), "correct horse battery");
	assert.equal(payload.workspace.value.settings.company, config.company);
	assert.ok(!JSON.stringify(payload).includes("correct horse"));
	status = await run({ op: "backupStatus" });
	assert.equal(status.passwordSet, true);
	assert.equal(status.lastKind, "portable");
	assert.ok(status.lastAt);
	// Retention: keep=1 prunes older POS-auto files, nothing else.
	fs.writeFileSync(path.join(folder, "keep-me.txt"), "x");
	await run({ op: "settings", settings: { ...config, backupSchedule: "daily", backupKeep: 1 } });
	result = await run({ op: "scheduledBackup", force: true });
	assert.equal(result.removed, 2);
	const autos = fs.readdirSync(folder).filter(name => name.startsWith("POS-auto-"));
	assert.deepEqual(autos, [path.basename(result.path)]);
	assert.ok(fs.existsSync(path.join(folder, "keep-me.txt")));
	// Daily schedule: not due again right after a backup; unlock agrees.
	const skipped = await run({ op: "scheduledBackup" });
	assert.equal(skipped.skipped, true);
	await run({ op: "lock" });
	const unlocked = await run({ op: "unlock", id: (await run({ op: "status" })).users[0].id, pin: setup.pin });
	assert.equal(unlocked.backupDue, false);
	// Clearing the password returns to encrypted copies.
	await run({ op: "setBackupPassword", password: "" });
	assert.equal((await run({ op: "backupStatus" })).passwordSet, false);
});

test("auto-backup retention only prunes POS-auto files beyond keep", () => {
	const { retention, autoName } = require("../autoBackup.cjs");
	const uuid = "123e4567-e89b-12d3-a456-426614174000";
	const names = [
		autoName(new Date(2026, 0, 1, 9, 0, 0, 1), uuid, "posabackup"),
		autoName(new Date(2026, 0, 2, 9, 0, 0, 1), uuid, "backup"),
		autoName(new Date(2026, 0, 3, 9, 0, 0, 1), uuid, "posabackup"),
		"POS-2026-01-01-manual.posabackup",
		"notes.txt",
	];
	assert.deepEqual(retention(names, 2), [names[0]]);
	assert.deepEqual(retention(names, 5), []);
	assert.equal(retention(names, 1).length, 2);
});
