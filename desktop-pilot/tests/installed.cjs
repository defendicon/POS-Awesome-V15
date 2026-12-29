const { _electron } = require("playwright-core");
const { DatabaseSync } = require("node:sqlite");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const test = require("node:test");

test("offline startup, SQLite restart and lazy payment preview", async (t) => {
	const executablePath =
		process.env.POS_PILOT_EXE ||
		path.resolve(__dirname, "../out/win-unpacked/POS Offline Pilot.exe");
	assert.ok(fs.existsSync(executablePath), "Build the Windows pilot first");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "posa-installed-"));
	t.after(() =>
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }),
	);
	for (const launches of [1, 2]) {
		const app = await _electron.launch({
			executablePath,
			args: [
				"--user-data-dir=" + dir,
				"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
			],
			timeout: 25000,
		});
		try {
			const page = await app.firstWindow({ timeout: 18000 });
			page.setDefaultTimeout(10000);
			page.on("pageerror", (error) => console.error(error.message));
			await page.context().setOffline(true);
			await page.locator("[data-launches='" + launches + "']").waitFor();
			assert.equal(page.url(), "posa://app/local.html");
			if (launches === 1) {
				await page.getByText("Terminal setup").waitFor();
				await page
					.getByRole("button", { name: "Check storage" })
					.click();
				await page.getByText("Check saved on launch 1").waitFor();
				assert.equal(
					await page.evaluate(async () => {
						try {
							await window.posPilot.storage({
								v: 1,
								op: "read",
								keys: ["invoice_outbox"],
							});
							return false;
						} catch {
							return true;
						}
					}),
					true,
				);
			} else {
				await page.getByText("Check saved on launch 1").waitFor();
				await page.getByTestId("pos-item-card-TEST01").click();
				await page.locator(".payment-summary-grid").waitFor();
				assert.ok(
					await page
						.getByRole("button", { name: "Submit sale" })
						.isDisabled(),
				);
				assert.equal(
					await page
						.locator(".payment-summary-grid input")
						.nth(1)
						.inputValue(),
					"125.50",
				);
			}
			assert.deepEqual(
				await page.evaluate(async () => ({
					db: (await indexedDB.databases()).length,
					node: typeof window.require,
					erp: typeof window.frappe,
					external: performance
						.getEntriesByType("resource")
						.filter((r) => /^https?:/.test(r.name)).length,
				})),
				{ db: 0, node: "undefined", erp: "undefined", external: 0 },
			);
		} catch (error) {
			for (const page of app.windows())
				console.error(
					await page
						.locator("body")
						.innerText({ timeout: 1500 })
						.catch(() => page.url()),
				);
			throw error;
		} finally {
			await app.close();
		}
		const db = new DatabaseSync(path.join(dir, "pilot.sqlite"), {
			open: true,
		});
		try {
			assert.equal(
				db.prepare("SELECT launches FROM pilot").get().launches,
				launches,
			);
			if (launches === 1)
				db.prepare("UPDATE pilot SET preview=?").run(
					JSON.stringify({
						item_code: "TEST01",
						item_name: "Test soap",
						rate: 125.5,
						currency: "PKR",
					}),
				);
		} finally {
			db.close();
		}
	}
	const restored = path.join(dir, "restored.sqlite");
	fs.copyFileSync(path.join(dir, "pilot.sqlite.backup"), restored);
	const copy = new DatabaseSync(restored);
	try {
		assert.equal(
			copy.prepare("PRAGMA integrity_check").get().integrity_check,
			"ok",
		);
		assert.equal(
			copy.prepare("SELECT launches FROM pilot").get().launches,
			1,
		);
		assert.equal(
			JSON.parse(copy.prepare("SELECT preview FROM pilot").get().preview)
				.item_code,
			"TEST01",
		);
	} finally {
		copy.close();
	}
});

test("standalone enrollment, cashier restart and switching back to ERPNext stay offline", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(),"posa-local-"));
	t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}));
	for (const first of [true,false]) {
		const app = await _electron.launch({
			executablePath:process.env.POS_PILOT_EXE || path.resolve(__dirname,"../out/win-unpacked/POS Offline Pilot.exe"),
			args:["--user-data-dir="+dir,"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
		});
		try {
			const page = await app.firstWindow();
			page.setDefaultTimeout(26000);
			await page.context().setOffline(true);
			const click = name => page.getByRole("button",{name,exact:true}).click();
			const fill = (field, val) => page.getByLabel(field).fill(val);
			if(first) {
				await click("Use standalone POS");
				await page.setViewportSize({ width: 390, height: 844 });
				await fill("Company name","Sample Local Store");
				assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
				await fill("Admin name","Manager");
				await fill("Admin PIN","728461");
				await fill("Confirm PIN","728461");
				await click("Create local company");
				await click(/^Inventory$/);
                await page.locator('input[list="choices-code"]').fill("001");
                await page.locator('input[list="choices-name"]').fill("Local Tea");
                await page.locator('input[list="choices-barcode"]').fill("00001999");
                await page.locator('input[list="choices-unit"]').fill("Each");
                await click("Save record");
                await page.getByText("Local Tea",{exact:true}).waitFor();
                const view=label=>page.getByLabel("Record type").selectOption({label});
                const enter=async fields=>{
                    for(const [key,value] of Object.entries(fields))
                        await page.locator('input[list="choices-'+key+'"]').fill(value);
                };
                const saveRecord=async()=>{await click("Save record");await page.getByText(/saved locally/).waitFor()};
                await enter({code:"002",name:"Coffee",unit:"Each"});
                await saveRecord();
                await click(/^Purchases$/);
                await view("Suppliers");
                await enter({code:"S",name:"Store"});
                await saveRecord();
                await click(/^Inventory$/);
                await view("Opening");
                await enter({reference:"start",item:"001",unit:"Each",quantity:"5"});
                await saveRecord();
                await click(/^Purchases$/);
                await view("Purchases");
                await enter({reference:"AB",supplier:"S",item:"001",unit:"Each",quantity:"10",rate:"5",paid:"60"});
                await click("Add purchase line");
                const inputs=page.locator(".extra input");
                for(const [i,val] of ["002","Each","2","12"].entries())await inputs.nth(i).fill(val);
                await saveRecord();
                await page.getByRole("cell",{name:"14",exact:true}).waitFor();
                await click(/^Inventory$/);
                await view("Inventory");
                await page.getByRole("cell",{name:"15",exact:true}).waitFor();
                await view("Ledger");
                await page.getByRole("cell",{name:"15",exact:true}).waitFor();
                await view("Prices");
                await enter({item:"001",unit:"Each",rate:"40"});
                await saveRecord();
                await click(/^Parties$/);
                await view("Customers");
                await page.getByText("Import Excel or CSV").click();
                await page.getByLabel("Import file").setInputFiles({name:"customers.csv",mimeType:"text/csv",buffer:Buffer.from('code,name,phone,list\n007,"Jane, Doe",01234,Retail')});
                await click("Confirm import");
                await page.getByText("Jane, Doe",{exact:true}).waitFor();
                if(process.env.POS_TEST_SUPPLIERS_XLSX){
                    await page.getByLabel("Record type").selectOption({label:"Suppliers"});
                    await page.getByLabel("Import file").setInputFiles(process.env.POS_TEST_SUPPLIERS_XLSX);
                    await click("Confirm import");
                    await page.getByText("Excel Supplier",{exact:true}).waitFor();
                }
                await click(/^shift$/i);
                await fill("Opening cash","100");
                await click("Open shift");
                await page.getByText(/Expected 100/).waitFor();
                await click(/staff/i);
				await fill("Cashier name","Tester");
				await fill("New PIN","193567");
				await fill("Confirm PIN","193567");
				await click("Add cashier");
				await page.getByText("Tester",{exact:true}).waitFor();
			} else {
				await page.getByLabel("Local user").selectOption({label:"Tester · cashier"});
				await fill("Local PIN","193567");
				await click("Unlock workspace");
				await page.getByText("Sample Local Store",{exact:true}).waitFor();
				assert.equal(await page.getByRole("button",{name:/staff/i}).count(),0);
				const attempt = await page.evaluate(()=>window.posPilot.terminal.standalone({op:"settings",role:"admin"}));
				assert.match(attempt.error,/Administrator/);
                await click("Billing");
                const scan=page.getByPlaceholder("Item, name or barcode");
                await scan.fill("00001999");
                await scan.press("Enter");
                await page.getByLabel("Quantity",{exact:true}).waitFor();
                await click(/Pay 40/);
                await page.locator("pre").filter({hasText:"TOTAL 40"}).waitFor();
                await click("New sale");
                await page.getByRole("button",{name:/Stock 14/}).waitFor();
                await page.getByText(/Receipts · 1/).click();
                await click(/S-.*Walk-In/);
                await page.getByText("Print receipt",{exact:true}).waitFor();
                await page.evaluate(()=>{window.print=()=>{document.body.dataset.printed="yes";};});
                await click("Print receipt");
                assert.equal(await page.evaluate(()=>document.body.dataset.printed),"yes");
                const pdf=await app.evaluate(async ({BrowserWindow})=>{
                    const bytes=await BrowserWindow.getAllWindows()[0].webContents.printToPDF({pageSize:"A4"});
                    return bytes.subarray(0,4).toString();
                });
                assert.equal(pdf,"%PDF");
                assert.equal(await page.getByText("Return items").count(),0);
                await click("Lock workspace");
                await page.getByLabel("Local user").selectOption({label:"Manager · admin"});
                await fill("Local PIN","728461");
                await click("Unlock workspace");
                await click("Billing");
                await page.getByText(/Receipts · 1/).click();
                await click(/S-.*Walk-In/);
                await page.getByText("Return items").click();
                await fill("Return quantity","0.5");
                await fill("Return reason","Sample return");
                await click("Review refund");
                await click("Confirm refund and restock");
                await page.locator("pre").filter({hasText:"TOTAL 20"}).waitFor();
                await click("New sale");
                await page.getByRole("button",{name:/Stock 14.5/}).waitFor();
                await click(/^Reports$/);
                await page.getByLabel("Record type").selectOption({label:"Reports"});
                await page.getByText("Net payments").getByText("-40.00",{exact:true}).waitFor();
                await click(/^shift$/i);
                await page.getByText(/Expected 120/).waitFor();
                await fill("Counted cash","120");
                await click("Close shift");
                await page.getByText(/Difference 0.00/).waitFor();
                await click(/^ERPNext$/i);
                await page.getByLabel("POS Profile",{exact:true}).waitFor();
                await click(/^overview$/i);
                await click("Back up standalone data");
                await page.getByText(/Verified backup/).waitFor();
                const copies=fs.readdirSync(dir).filter(n=>n.startsWith("standalone.sqlite.")&&n.endsWith(".backup"));
                assert.equal(copies.length,1);
                assert.equal(fs.readFileSync(path.join(dir,copies[0])).includes("Local Tea"),false);
                await app.evaluate(({dialog},dir)=>{dialog.showOpenDialog=async()=>({filePaths:[dir]})},dir);
                await page.getByText("Create portable backup",{exact:true}).click();
                await page.getByLabel("Recovery password",{exact:true}).fill("test portable password");
                await fill("Repeat recovery password","test portable password");
                await click("Choose backup folder");
                await page.getByText(/Verified backup.*posabackup/).waitFor();
				await click("Lock workspace");
				await click("Switch to ERPNext");
				await page.getByLabel("ERPNext site").waitFor();
				await click("Use standalone POS");
				await page.getByLabel("Local user").waitFor();
			}
			assert.equal(await page.evaluate(()=>performance.getEntriesByType("resource").filter(r=>/^https?:/.test(r.name)).length),0);
		} finally {await app.close();}
	}
	const portable=fs.readdirSync(dir).find(n=>n.endsWith(".posabackup"));
    assert.ok(portable);
    const dest=path.join(dir,"replacement");
    const app=await _electron.launch({
       executablePath:process.env.POS_PILOT_EXE||path.resolve(__dirname,"../out/win-unpacked/POS Offline Pilot.exe"),
       args:["--user-data-dir="+dest,"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"]
    });
    try{
        const page=await app.firstWindow();
        page.setDefaultTimeout(26000);
        await page.context().setOffline(true);
        await app.evaluate(({dialog},file)=>{
          dialog.showOpenDialog=async()=>({filePaths:[file]});
          dialog.showMessageBox=async()=>({response:1});
        },path.join(dir,portable));
        const click=name=>page.getByRole("button",{name,exact:true}).click();
        await click("Use standalone POS");
        await page.getByText("Restore portable backup",{exact:true}).click();
        await page.getByLabel("Recovery password",{exact:true}).fill("test portable password");
        await click("Choose backup file");
        await page.getByLabel("Local PIN").fill("728461");
        await click("Unlock workspace");
        await click("Billing");
        await page.getByText(/Receipts · 2/).waitFor();
        await page.getByRole("button",{name:/Stock 14.5/}).waitFor();
        await click(/^shift$/i);
        await page.getByText(/Difference 0.00/).waitFor();
    }finally{await app.close()}
    const bytes = fs.readFileSync(path.join(dir,"standalone.sqlite"));
	for (const secret of ["Sample Local Store","728461","193567","Manager"])
		assert.equal(bytes.includes(secret),false);
});

test("standalone restores its own protected session in the tray without unlocking",async t=>{
 const executablePath=process.env.POS_PILOT_EXE||path.resolve(__dirname,"../out/win-unpacked/POS Offline Pilot.exe");
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"posa-tray-"));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}));
 const site="https://standalone.test.invalid";
 const id=require("node:crypto").createHash("sha256").update(site).digest("hex");
 for(const restart of [false,true]){
 const app=await _electron.launch({executablePath,args:["--user-data-dir="+dir,"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",...(restart?["--pos-tray"]:[])]});
 try{
 const page=await app.firstWindow();
 page.setDefaultTimeout(26000);
 await app.evaluate(({session},id)=>{
 globalThis.pulls=0;
 for(const mode of ["login","sync"]){
 const s=session.fromPartition("standalone-"+mode+"-"+id,{cache:false});
 s.protocol.handle("https",async request=>{
 const url=new URL(request.url);
 if(url.pathname==="/login")return new Response("<button onclick=\"document.cookie='sid=privateFixture;Secure;path=/'\">Fixture login</button>",{headers:{"content-type":"text/html"}});
 const message=value=>Response.json({message:value});
 if(url.pathname.endsWith("get_logged_user"))return message("owner@test.invalid");
 if(url.pathname.endsWith("inspect_profile"))return message({token:"fixture",target:{company:"Company",profile:"Shop",warehouse:"W",currency:"PKR",priceList:"Retail",customer:"Walk-In",payments:["Cash"]}});
 const a=await request.json();
 if(url.pathname.endsWith("ingest"))return message({source:a.source,version:a.version,accepted:a.rows.length,counts:{created:a.rows.length,updated:0,unchanged:0}});
 if(url.pathname.endsWith("changes")){
 if(mode==="sync")globalThis.pulls++;
 return message({source:a.source,more:false,cursor:{},rows:[]});
 }
 return new Response("",{status:404});
 });
 }
 },id);
 const click=name=>page.getByRole("button",{name,exact:true}).click();
 if(!restart){
 await click("Use standalone POS");
 for(const [field,value] of Object.entries({"Company name":"Sample","Admin name":"Admin","Admin PIN":"617253","Confirm PIN":"617253"}))await page.getByLabel(field).fill(value);
 await click("Create local company");
 await click("ERPNext");
 await page.getByLabel("ERPNext site").fill(site);
 await page.getByLabel("POS Profile").fill("Shop");
 const modal=app.waitForEvent("window",{timeout:8000});
 await click("Sign in and check profile");
 await (await modal).getByText("Fixture login").click();
 await page.getByLabel(/Apply ERPNext changes/).check();
 await page.getByLabel(/Keep syncing/).check();
 await click("Sync standalone records");
 await page.getByText(/Background sync ·/).waitFor();
 assert.equal(fs.existsSync(path.join(dir,"pos-session.bin")),false);
 assert.equal(fs.readFileSync(path.join(dir,"standalone-session.bin")).includes("privateFixture"),false);
 await click("Lock workspace");
 await page.getByLabel("Local PIN").waitFor();
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
 }
 for(let i=0;i<65&&!await app.evaluate(()=>globalThis.pulls);i++)await new Promise(resolve=>setTimeout(resolve,200));
 assert.ok(await app.evaluate(()=>globalThis.pulls>0));
 assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false);
 if(restart){
 await app.evaluate(({BrowserWindow})=>{BrowserWindow.getAllWindows()[0].show()});
 await page.getByLabel("Local PIN").fill("617253");
 await click("Unlock workspace");
 await click("ERPNext");
 await page.getByText("Background sync history",{exact:true}).waitFor();
 await click("Sync now");
 for(let i=0;i<50&&(await app.evaluate(()=>globalThis.pulls))<2;i++)await new Promise(resolve=>setTimeout(resolve,200));
 assert.ok(await app.evaluate(()=>globalThis.pulls>=2));
 await click("Stop background sync and forget its session");
 await page.getByText(/Background sync ·/).waitFor({state:"hidden"});
 assert.equal(fs.existsSync(path.join(dir,"standalone-session.bin")),false);
 }
 }finally{await app.close()}
 }
});
