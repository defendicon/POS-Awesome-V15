const { _electron } = require("playwright-core");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { createHash, webcrypto } = require("node:crypto");

async function provision() {
	const salt = webcrypto.getRandomValues(new Uint8Array(16)),
		iv = webcrypto.getRandomValues(new Uint8Array(12));
	const material = await webcrypto.subtle.importKey(
		"raw",
		Buffer.from("2468"),
		"PBKDF2",
		false,
		["deriveKey"],
	);
	const key = await webcrypto.subtle.deriveKey(
		{ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 },
		material,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt"],
	);
	const now = Math.floor(Date.now() / 1000);
	const claims = {
		supervisor: !!process.env.POS_FUND,
		session_user: "terminal@test.invalid",
		cashier: "cashier",
		pos_profile: "Shop",
		issued_at: now - 60,
		expires_at: now + 3600,
	};
	const token =
		Buffer.from(JSON.stringify(claims)).toString("base64url") + ".test";
	const cipher = await webcrypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		key,
		Buffer.from(token),
	);
	const b64 = (data) => Buffer.from(data).toString("base64");
	return {
		version: 1,
		iterations: 600000,
		salt: b64(salt),
		iv: b64(iv),
		ciphertext: b64(cipher),
		expires_at: claims.expires_at,
	};
}

test("packaged login, restart, receipt, lost response and one submission on reconnect", async (t) => {
	const executablePath =
		process.env.POS_PILOT_EXE ||
		path.resolve(__dirname, "../out/win-unpacked/POS Offline Pilot.exe");
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-session-"));
	t.after(() =>
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
	);
	const site = "https://erp.test.invalid";
	const partition =
		"persist:pos-erp-" + createHash("sha256").update(site).digest("hex");
	let savedMarker = "";
	for (const phase of (process.env.POS_REALTIME || process.env.POS_RECOVERY) ? [0] : (process.env.POS_TRAY_START || process.env.POS_CART_ORDER) ? [0, 1] : [0, 1, 2, 3]) {
		const startup = phase === 1 && !!process.env.POS_TRAY_START;
		const first = phase === 0;
		const dedicated = !process.env.POS_LEGACY_SHIFT;
		const app = await _electron.launch({
			executablePath,
			args: [
				...(startup ? ["--pos-tray"] : []),
				"--user-data-dir=" + dir,
				"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
			],
			timeout: 25000,
		});
		const page = await app.firstWindow();
		try {
			page.setDefaultTimeout(9500);
			page.on("pageerror", (err) => console.error(err.message));
			await page.getByText("Terminal setup").waitFor();
			const syncButton = page.getByRole("button", { name: "Sync details", exact: true });
			const syncPanel = page.getByRole("dialog", { name: "Sync details" });
			const closeSync = () => syncPanel.getByRole("button", { name: "Close sync details" }).click();
			if (first || phase === 3 || startup) {
				await app.evaluate(
					({ session, app }, { partition, access, savedMarker, dedicated, multiple }) => {
						globalThis.testMarker = savedMarker;
						const ses = session.fromPartition(partition, {
							cache: false,
						});
						const user = "terminal@test.invalid";
						const profile = {
							print_format: "Cash Copy",
							letter_head: "Store",
							name: "Shop",
							modified: "2026-12-19",
							company: "Store",
							warehouse: "Warehouse",
							currency: "PKR",
							selling_price_list: "Retail",
							customer: "C1",
							payments: [
								{ mode_of_payment: "Cash", default: 1 },
								{ mode_of_payment: "Wire" },
							],
							update_stock: 1,
							posa_enable_below_cost_guard: 1,
							posa_allow_user_to_edit_item_discount: 1,
						};
						const data = {
							get_logged_user: user,
							get_terminal_state: {
								pos_profile: "Shop",
								active_cashier: "cashier",
								locked: false,
							},
							check_opening_shift: {
								pos_profile: profile,
								device_registers: true,
								offline_shifts: dedicated,
								pos_opening_shift: {
									name: "S1",
									balance_details: [{mode_of_payment:"Cash", amount:10}],
									company: "Store",
									user,
									status: "Open",
									docstatus: 1,
									pos_profile: "Shop",
								},
							},
							get_terminal_employees: [
								{
									user: "cashier",
									full_name: "Cashier",
									enabled: 1,
									offline_access: access,
								},
							],
						};
						const rows = {
							sync_bootstrap_config: [
								[
									"bootstrap_config",
									{
										profile_name: "Shop",
										company: "Store",
										checkout: {
											terminal_version: 14,
                                            reward_snapshot:2,
                                            gift_funding:{source:"Till",liability:"Liability",mode:"Cash",currency:"PKR"},
											offline_cash: { expense:true, accounts:["Fuel"], mode:"Cash", source:"Till", currency:"PKR", limit:10 },
											change_date: true,
											offers: [],
											payment_types: {
												Cash: "Cash",
												Wire: "Bank",
											},
											floor: {
												enabled: true,
												action: "Block",
												minimum_margin_percentage: 5,
												missing_cost_action: "Block",
											},
											whole_uoms: ["Box"],
											timezone: "Asia/Karachi",
											precision: 2,
											taxes: [],
										},
									},
								],
								[
									"price_list_meta",
									{ selected_price_list: "Retail" },
								],
							],
							sync_items: [
								[
									"item::ABC",
									{
										item_code: "ABC",
										item_group: "Soap",
										item_name: "Synthetic soap",
										stock_uom: "Box",
										_buying_prices_by_uom: {
											Box: { base_price_list_rate: 80 },
										},
										is_stock_item: 1,
										barcodes: ["321"],
									},
								],
							],
							sync_customers: [
								[
									"customer::C1",
									{
										name: "C1",
										customer_name: "Sample customer",
									},
								],
							],
							sync_item_prices: [
								[
									"item_price::P1",
									{
										name: "P1",
										item_code: "ABC",
										price_list: "Retail",
										price_list_rate: 123.45,
										currency: "PKR",
									},
								],
							],
							sync_stock: [
								[
									"stock::ABC",
									{
										item_code: "ABC",
										warehouse: "Warehouse",
										actual_qty: 17,
									},
								],
							],
							sync_pricing_rules: [],
							sync_currency_scope: [
								["currency_options", [{ name: "PKR" }]],
							],
							sync_payment_method_currencies: [
								[
									"payment_method_currencies",
									{
										company: "Store",
										pos_profile: "Shop",
										mapping: {
											Wire: {
												account: "Bank - S",
												account_type: "Bank",
												account_currency: "PKR",
											},
											Cash: {
												account: "Cash - S",
												account_type: "Cash",
												account_currency: "PKR",
											},
										},
									},
								],
							],
						};
						if (multiple) {
							const names = ["Hand wash", "Glass cleaner", "Laundry liquid", "Citrus soap", "Surface cleaner", "Shampoo"];
							for (const [i, item_name] of names.entries()) {
								const item_code = "SKU-" + i;
								rows.sync_items.push(["item::" + item_code, {...rows.sync_items[0][1],item_code,item_name,barcodes:[String(800+i)]}]);
								rows.sync_item_prices.push(["item_price::PX"+i, {...rows.sync_item_prices[0][1],item_code,name:"PX"+i,price_list_rate:115+i}]);
								rows.sync_stock.push(["stock::"+item_code,{...rows.sync_stock[0][1],item_code,actual_qty:30+i}]);
							}
							rows.sync_items.push(["item::XYZ", {...rows.sync_items[0][1],item_code:"XYZ", item_name:"Second soap", barcodes:["654"]}]);
							rows.sync_item_prices.push(["item_price::P2", {...rows.sync_item_prices[0][1],item_code:"XYZ",name:"P2",price_list_rate:100}]);
							rows.sync_stock.push(["stock::XYZ",{...rows.sync_stock[0][1],item_code:"XYZ",actual_qty:21}]);
						}
						let committed = null;
						globalThis.testPosts = 0;
						app.on("web-contents-created", (_event, contents) => {
							contents.print = (opts, callback) => {
								globalThis.printedURL = contents.getURL();
								callback(true);
							};
						});
						const handleFixture = async (request) => {
							const url = new URL(request.url);
							if (url.pathname === "/printview")
								return new Response("<p>Invoice fixture</p>", {
									headers: { "Content-Type": "text/html" },
								});
							if (url.pathname === "/login")
								return new Response(
									"<button onclick=\"document.cookie='sid=test;Secure;path=/'\">Fixture login</button>",
									{
										headers: {
											"content-type": "text/html",
										},
									},
								);
							let method = url.pathname.split(".").at(-1);
							if (dedicated && method === "check_opening_shift") {
								if (url.searchParams.get("native") !== "1") throw Error("Web opening requested");
								if (!url.searchParams.get("register")) return Response.json({message:{
									profiles:[{name:"Shop",company:"Store",currency:"PKR",modes:["Cash"]}],csrf_token:"fixture"
								}});
								const marker = url.searchParams.get("register");
								if (marker !== globalThis.testMarker) {
									const retired = marker === globalThis.retiredMarker;
									return Response.json({message:{
										profiles:[{name:"Shop",company:"Store",warehouse:"Warehouse",currency:"PKR",modes:["Cash"]}],
										csrf_token:"fixture",
										recovery:{marker,user,state:retired ? "Retired" : "Missing",opening:retired ? "S1" : null},
									}});
								}
								return Response.json({message:{...data.check_opening_shift,register:globalThis.testMarker}});
							}
							if (dedicated && method === "open_shift") {
								const args=await request.json();
								if (args.balances.Cash !== 10 || !args.terminal || !args.device ||
									args.pos_profile !== "Shop" || request.method !== "POST") throw Error("Invalid opening");
								if (args.offline) {
									if (args.offline.previous !== globalThis.closedMarker || !args.offline.token)
										throw Error("Missing previous closing");
									data.check_opening_shift.pos_opening_shift.name = "POSA-OFF-"+args.marker;
								}
								if (globalThis.replacing) {
									if (args.device !== globalThis.previousDevice) throw Error("Changed device");
									data.check_opening_shift.pos_opening_shift.name = "S2";
								}
								globalThis.previousDevice = args.device;
								globalThis.testMarker=args.marker;
								return Response.json({message:{...data.check_opening_shift,register:args.marker}});
							}
							if(method==="balances"){
                                const params=await request.json();
                                return Response.json({message:{reservation:1,marker:globalThis.testMarker,opening:params.opening,rows:[],currency:"PKR",next:null}});
                            }
                            if(method==="fund"){
                                const args=await request.json();
                                if(!args.token || !args.terminal || !args.code.startsWith("GC-") || !args.captured) throw Error("Invalid gift funding");
                                globalThis.funded=(globalThis.funded||0)+args.amount;
                                return Response.json({message:{id:args.request_id,amount:args.amount,opening:args.opening,currency:"PKR"}});
                            }
                            if (dedicated && method === "register_cash") {
								const args=await request.json();
								if (!args.token || !args.captured || args.fields.account!=="Fuel" || args.fields.amount!==3 || args.opening!=="S1" || !args.terminal || !args.request_id)
									throw Error("Invalid cash withdrawal");
								globalThis.movement = args.request_id;
								return Response.json({message:{id:args.request_id,name:"M1",mode:"Cash",currency:"PKR",opening:"S1",total:3}});
							}
							if (dedicated && method === "sync_close") {
								const args=await request.json();
								if (!globalThis.reported || globalThis.testPosts !== 1 || !args.offline.token ||
									args.opening !== "S1" || args.marker !== globalThis.testMarker ||
									args.counted[0].amount !== (globalThis.movement ? 130 : 133)+(globalThis.funded||0) || !args.terminal) throw Error("Out-of-order close");
								globalThis.closedMarker=args.marker;
								return Response.json({message:{opening:"S1",marker:args.marker,finished:true}});
							}
							if (dedicated && method === "preview_close") {
								const args=await request.json();
								if (args.opening !== "S1" || !args.terminal) throw Error("Invalid closing");
								return Response.json({message:{opening:"S1",invoices:1,rows:[{mode:"Cash",currency:"PKR",expected:133.45}]}});
							}
							data.checkpoint = {
								epoch: "abc",
								batch: globalThis.newCatalog ? 1 : 0,
								more: false,
							};
							if (method === "changes" && globalThis.newCatalog) {
								return Response.json({
									message: {
										rows: {
											items: [{ ...rows.sync_items[0][1], item_name: "Updated soap" }],
											customers: [
												{
													...rows.sync_customers[0][1],
													customer_name: "Updated customer",
												},
											],
											prices: [
												{ ...rows.sync_item_prices[0][1], price_list_rate: 131.25 },
											],
											stock: [{ ...rows.sync_stock[0][1], actual_qty: 27 }],
											rules: [],
										},
										removed: {
											items: [],
											customers: [],
											prices: [],
											stock: [],
											rules: [],
										},
										next: null,
										reload: [],
									},
								});
							}
							let delta = null;
							if (method === "page") {
								delta = await request.json();
								method = {
									items: "sync_items",
									prices: "sync_item_prices",
									customers: "sync_customers",
									stock: "sync_stock",
									payments: "sync_payment_method_currencies",
									rules: "sync_pricing_rules",
									currencies: "sync_currency_scope",
								}[delta.resource];
								url.searchParams.set(
									"pos_profile",
									delta.params.pos_profile,
								);
								url.searchParams.set(
									"schema_version",
									delta.params.schema_version,
								);
							}
							if (
								url.pathname.endsWith("terminal_cutover.status")
							)
								return Response.json({
									message: {
										opening: data.check_opening_shift.pos_opening_shift.name,
										profile: "Shop",
										user,
										state: globalThis.forcedClose ? "Closed" : globalThis.retiredMarker && url.searchParams.get("register") === globalThis.retiredMarker
											? "Retired"
											: globalThis.testMarker && url.searchParams.get("register") === globalThis.testMarker
											? "Native"
											: "Web",
										marker: globalThis.retiredMarker && url.searchParams.get("register") === globalThis.retiredMarker
											? globalThis.retiredMarker : globalThis.testMarker,
										csrf_token: "fixture",
									},
								});
							if (
								url.pathname.endsWith("terminal_cutover.change")
							) {
								const req = await request.json();
								if (
									!globalThis.testMarker &&
									(req.action !== "register" ||
										!req.report.device || req.terminal === req.marker)
								)
									throw Error("Independent registration expected");
								if (dedicated && req.action === "finish" && (req.report.counts[0] !== 133 || req.report.rows[0].expected !== 133.45))
									throw Error("Missing closing counts");
								if (req.action === "finish") globalThis.finishedRegister = req.marker;
								globalThis.testMarker = req.marker;
								return Response.json({
									message: {
										opening: data.check_opening_shift.pos_opening_shift.name,
										marker: req.marker,
										state:
											req.action === "finish"
												? "Web"
												: "Native",
									},
								});
							}
							if (
								method === "checkpoint" &&
								globalThis.failRefresh
							) {
								globalThis.failRefresh = false;
								return Response.json({}, { status: 503 });
							}
							if (method === "lookup") {
								const args = await request.json();
								if (
									!args.terminal ||
									args.query !== "ABC" ||
									request.method !== "POST" ||
									url.search
								)
									throw Error("Unexpected live lookup");
								return Response.json({
									message: {
										opening: args.opening,
										resource: args.resource,
										rows: [
											{
												item_code: "ABC",
												item_name: "Live soap",
												stock_uom: "Box",
												actual_qty: 25,
											},
										],
									},
								});
							}
							if (method === "shift_report") {
								const { report, opening, terminal } =
									await request.json();
								if (
									!terminal ||
									opening !== "S1" ||
									report.count !== 1 ||
									report.balances[0].expected !== 133.45 ||
									report.balances[0].difference !== -0.45
								)
									throw Error("Shift balance mismatch");
								globalThis.reported=true;
								return Response.json({
									message: { id: report.id, opening },
								});
							}
							if (method === "terminal_invoice_status") {
								const client_request_id =
									url.searchParams.get("client_request_id");
								return Response.json({
									message: {
										user,
										client_request_id,
										csrf_token: "fixture",
										missing: !committed,
										invoice: committed,
									},
								});
							}
							if (method === "submit_invoice_outbox_entry") {
								globalThis.testPosts++;
								const body = await request.json();
								if (
									request.method !== "POST" ||
									request.headers.get(
										"X-Frappe-CSRF-Token",
									) !== "fixture" ||
									url.search ||
									body.invoice.posa_client_request_id !==
										body.client_request_id ||
									!body.terminal ||
									body.invoice.grand_total !== 123.45
								)
									return Response.json({}, { status: 400 });
								committed = {
									doctype: "Sales Invoice",
									name: "SINV-TEST",
									docstatus: 1,
								};
								return Response.json({}, { status: 503 });
							}
							if (data[method])
								return Response.json({ message: data[method] });
							if (
								!rows[method] ||
								url.searchParams.get("pos_profile") !== "Shop"
							)
								return Response.json({}, { status: 400 });
							return Response.json({
								message: {
									delta_version: delta ? 1 : undefined,
									page_digest: delta
										? delta.resource
										: undefined,
									unchanged: !!delta?.previous,
									changes: delta?.previous
										? []
										: rows[method].map(([key, data], i) => {
												if (!delta)
													return { key, data };
												const digest = String(
													i + 1,
												).padStart(64, "0");
												return delta.known.includes(
													digest,
												)
													? { digest }
													: { key, data, digest };
											}),
									deleted: [],
									has_more: false,
									schema_version:
										url.searchParams.get("schema_version"),
									next_watermark: "2026-12-19",
								},
							});
						};
						ses.protocol.handle("https",handleFixture);
						const background = session.fromPartition(
							partition.replace("persist:pos-erp-", "pos-sync-"),
							{ cache: false },
						);
						background.protocol.handle("https", (request) => {
							globalThis.backgroundAttempts = (globalThis.backgroundAttempts || 0) + 1;
							if (!globalThis.reconnected) return Response.json({}, { status: 503 });
							if (request.url.includes("get_terminal_employees") &&
								new URL(request.url).searchParams.get("include_offline_access") !== "0")
								throw Error("Locked sync requested new grants");
							return handleFixture(request);
						});
					},
					{ partition, access: await provision(), savedMarker, dedicated, multiple:!!process.env.POS_CART_ORDER },
				);
			}
			if (startup) {
				const db = new DatabaseSync(path.join(dir, "terminal.sqlite"), {
					readOnly: true,
				});
				try {
					const generation = () =>
						db.prepare("SELECT generation FROM terminal").get().generation;
					const old = generation();
					assert.equal(
						await app.evaluate(({ BrowserWindow }) =>
							BrowserWindow.getAllWindows()[0].isVisible(),
						),
						false,
					);
					await app.evaluate(() => {
						globalThis.reconnected = true;
						globalThis.newCatalog = true;
					});
					for (let n = 0; n < 100 && old === generation(); n++)
						await page.waitForTimeout(200);
					assert.notEqual(generation(), old);
					assert.equal(
						await app.evaluate(({ BrowserWindow }) =>
							BrowserWindow.getAllWindows()[0].isVisible(),
						),
						false,
					);
				} finally {
					db.close();
				}
				await page.context().setOffline(true);
				await app.evaluate(({ app }) => {
					app.emit("second-instance", {}, ["POS"]);
				});
				await page.getByLabel("Cashier PIN").fill("2468");
				await page.getByText("Unlock offline").click();
				await page
					.locator(".catalog")
					.getByText("Updated soap", { exact: true })
					.waitFor();
				for (const [tab, value] of [
					["Customers", "Updated customer"],
					["Prices", "131.25"],
					["Stock", "27"],
				]) {
					await page.getByRole("navigation",{name:"Register navigation"}).getByRole("button",{name:tab,exact:true}).click();
					await page
						.locator(".catalog")
						.getByRole("cell", { name: value, exact: true })
						.waitFor();
				}
				continue;
			}
			if (first) {
				await page.getByLabel("ERPNext site").fill(site);
				const modal = app.waitForEvent("window", { timeout: 8000 });
				await page
					.getByRole("button", { name: "Sign in to ERPNext" })
					.click();
				const auth = await modal;
				assert.equal(
					await auth.evaluate(() => typeof window.posPilot),
					"undefined",
				);
				await auth.getByText("Fixture login").click({ timeout: 5000 });
				if (dedicated) {
					await page.getByLabel("Cash", {exact:true}).fill("10");
					await page.getByRole("button",{name:"Open device shift"}).click();
					await page.getByText(/Independent device shift/).waitFor();
				} else await page.getByText(/Independent register/).waitFor();
				await page
					.getByRole("button", { name: "Prepare this profile" })
					.click();
				await page.getByLabel("Cashier PIN").waitFor();
				await syncButton.click();
				await syncPanel.getByText("Last catalog sync").waitFor();
				assert.notEqual(await syncPanel.locator("dd").first().innerText(), "—");
				assert.ok(!(await syncPanel.innerText()).includes("terminal@test.invalid"));
				await closeSync();
				savedMarker = await app.evaluate(() => globalThis.testMarker);
				assert.ok(savedMarker.length >= 32);
				await page.getByLabel("Cashier PIN").fill("2468");
				await page.getByText("Unlock offline").click();
			} else {
				await page.context().setOffline(true);
				if (phase === 1) {
					await syncButton.click();
					assert.equal(await syncPanel.getByRole("button",{name:/Retry/}).count(),0);
					await syncPanel.getByRole("button",{name:"Sync history"}).click();
					await syncPanel.getByLabel("Errors only").check();
					await syncPanel.locator(".events").getByText(/ERPNext is unavailable/).first().waitFor();
					if (process.env.POS_HISTORY_SCREENSHOT) await page.screenshot({path:process.env.POS_HISTORY_SCREENSHOT});
					await closeSync();
				}
				await page.getByLabel("Cashier PIN").fill("1111");
				await page.getByText("Unlock offline").click();
				await page.getByText(/Invalid PIN/).waitFor();
				assert.equal(await page.locator("table").count(), 0);
				await page.getByLabel("Cashier PIN").fill("2468");
				await page.getByText("Unlock offline").click();
			}
			await page
				.locator(".catalog")
				.getByText("Synthetic soap", { exact: true })
				.waitFor();
			if (first) {
				await page.getByText("Automatic sync enabled").waitFor();
				await page.getByLabel("Search items").fill("ABC");
				// Wait for the debounced SQLite search before simulating a failed refresh.
				await page.locator(".catalog").getByText("Synthetic soap", { exact: true }).waitFor();
				await page.getByText("Check ERPNext", { exact: true }).click();
				await page.getByText(/Live soap/).waitFor();
				await app.evaluate(() => {
					globalThis.failRefresh = true;
				});
				await page.getByText("Refresh now", { exact: true }).click();
				await page.getByText(/Using saved catalog/).waitFor();
				await syncButton.click();
				await syncPanel.getByText(/ERPNext is unavailable/).waitFor();
				if (process.env.POS_SYNC_SCREENSHOT) await page.screenshot({path:process.env.POS_SYNC_SCREENSHOT});
				await closeSync();
				await page
					.locator(".catalog")
					.getByText("Synthetic soap", { exact: true })
					.waitFor();
				await page.getByText("Refresh now", { exact: true }).click();
				await page
					.getByText(/Changes synced · 0 rows downloaded/)
					.waitFor();
				if (process.env.POS_RECOVERY) {
					await page.getByText("Lock terminal").click();
					await page.getByLabel("Cashier PIN").waitFor();
					await app.evaluate((_, retired) => {
						globalThis.replacing = true;
						if (retired) globalThis.retiredMarker = globalThis.testMarker;
						globalThis.testMarker = "";
					}, process.env.POS_RECOVERY === "retired");
					await page.getByLabel("ERPNext site").fill(site);
					const popup = app.waitForEvent("window");
					await page.getByRole("button", {name:"Sign in to ERPNext"}).click();
					await (await popup).getByText("Fixture login").click();
					if (dedicated) {
						await page.getByText(/Previous register backed up/).waitFor();
						await page.getByLabel("Cash", {exact:true}).fill("10");
						await page.getByRole("button", {name:"Open device shift"}).click();
						await page.getByText(/Independent device shift/).waitFor();
						await page.getByRole("button", {name:"Prepare this profile"}).click();
					}
					await page.getByText(/Profile saved/).waitFor();
					await page.getByLabel("Cashier PIN").waitFor();
					const replacement = await app.evaluate(() => globalThis.testMarker);
					assert.ok(replacement.length >= 32 && replacement !== savedMarker);
					await page.getByLabel("Cashier PIN").fill("2468");
					await page.getByText("Unlock offline").click();
					await page.getByText("Automatic sync enabled").waitFor();
					await syncButton.click();
					await syncPanel.getByRole("button",{name:"Sync history"}).click();
					await syncPanel.locator(".events").getByText(/ERPNext is unavailable/).first().waitFor();
					await closeSync();
					continue;
				}
				if (process.env.POS_REALTIME) {
					await app.evaluate(({ BrowserWindow }) => {
						globalThis.newCatalog = true;
						BrowserWindow.getAllWindows()[0].webContents.send("terminal:catalog");
					});
					await page.locator(".catalog").getByText("Updated soap", { exact: true }).waitFor();
					await page.getByText(/Changes synced · 4 rows downloaded/).waitFor();
					continue;
				}
			}
			if (!first) {
				await page.locator(".customer .dp__input").waitFor();
				if(process.env.POS_CUSTOMER_QUEUE && phase===1){
					await page.getByRole("button",{name:"New customer"}).click();
					await page.getByLabel("Customer name",{exact:true}).fill("Local Sample Customer");
					await page.getByLabel("Mobile number").fill("03012345678");
					await page.getByPlaceholder("ERPNext customer group").fill("Retail");
					await page.getByPlaceholder("ERPNext territory").fill("Local");
					await page.getByRole("button",{name:"Save offline"}).click();
					await page.getByText(/Customer .*Local Sample Customer/).waitFor();
				}
				if(process.env.POS_CUSTOMER_QUEUE && phase===2){
					await page.getByText(/Customers pending.*1/).waitFor();
					const db=new DatabaseSync(path.join(dir,"terminal.sqlite"),{readOnly:true});
					try{
						const records=db.prepare("SELECT cipher FROM customer_requests").all();
						assert.equal(records.length,1);
						assert.equal(Buffer.from(records[0].cipher).includes("Local Sample Customer"),false);
					}finally{db.close();}
					return;
				}
				assert.equal(await page.locator(".catalog > nav:first-child").count(),0);
				await page.getByLabel("Find customer").fill("C1 sample");
				await page.locator(".picker button[data-result]").waitFor();
				await page.getByLabel("Find customer").press("Escape");
				if (process.env.POS_CART_ORDER) {
					await page.getByLabel("Find customer").fill("C1");
					await page.getByLabel("Find customer").press("Enter");
					await page.locator(".customer-search .picker").waitFor({state:"hidden"});
					await page.getByLabel("Search items").waitFor();
				}
			}
			await page.getByLabel("Search items").fill("no-such-code");
			await page
				.locator(".catalog")
				.getByText("Synthetic soap", { exact: true })
				.waitFor({ state: "hidden" });
			await page.getByLabel("Search items").fill("321");
			await page
				.locator(".catalog")
				.getByText("Synthetic soap", { exact: true })
				.waitFor();
			await page.locator(".catalog")
				.getByRole("button", { name: "Search", exact: true })
				.click();
			await page
				.locator(".catalog")
				.getByText("Synthetic soap", { exact: true })
				.waitFor();
			await page.getByRole("navigation",{name:"Register navigation"}).getByRole("button",{name:"Customers",exact:true}).click();
			await page.getByLabel("Search customers").fill("C1 sample");
			await page.getByRole("cell", { name: "Sample customer" }).waitFor();
			await page.getByRole("navigation",{name:"Register navigation"}).getByRole("button",{name:"Prices",exact:true}).click();
			await page
				.locator(".catalog")
				.getByRole("cell", { name: "123.45", exact: true })
				.waitFor();
			await page.getByRole("navigation",{name:"Register navigation"}).getByRole("button",{name:"Stock",exact:true}).click();
			await page.getByRole("cell", { name: "17", exact: true }).waitFor();
			if (phase === 1) {
				await page.getByText(dedicated ? "Open cashier shift" : "Open Shift", { exact: true }).click();
				await page.locator(".shift-sheet input").first().fill("10");
				await page.getByText("Confirm opening").click();
				await page.getByText(dedicated ? "Close cashier shift" : "Close Shift", { exact: true }).waitFor();
				await page.getByLabel("Invoice item search").fill("321");
				await page
					.locator(".catalog")
					.getByText("Synthetic soap", { exact: true })
					.waitFor();
				if (process.env.POS_TEST_SCREENSHOT) {
					await page.setViewportSize({ width: 1600, height: 900 });
					await page.screenshot({
						path: process.env.POS_TEST_SCREENSHOT,
					});
					await page.setViewportSize({ width: 1024, height: 720 });
				}

				await page.getByRole("navigation",{name:"Register navigation"}).getByRole("button",{name:"Billing",exact:true}).click();
				await page
					.getByRole("button", { name: "Card", exact: true })
					.click();
				await page.getByTestId("pos-item-card-ABC").waitFor();
				await page
					.getByRole("button", { name: "List", exact: true })
					.click();
				await page.getByLabel("Search items").fill("321");
				await page.getByLabel("Search items").press("Enter");
				await page.getByText("Total 123.45 PKR").waitFor();
				await page.getByTestId("cart-row-ABC").waitFor();
				if (process.env.POS_CART_ORDER) {
					const discountSwitch = page.locator(".discount-switch");
					await discountSwitch.click();
					await page.getByLabel("Discount per unit", {exact:true}).fill("1");
					await page.getByRole("button",{name:"Apply",exact:true}).click();
					await page.getByText("Total 122.45 PKR").waitFor();
					await discountSwitch.click();
					await page.getByLabel("Discount %", {exact:true}).fill("0");
					await page.getByRole("button",{name:"Apply",exact:true}).click();
					await page.getByText("Total 123.45 PKR").waitFor();
					await page.getByLabel("Search items").fill("654");
					await page.getByLabel("Search items").press("Enter");
					await page.getByText("Total 223.45 PKR").waitFor();
					const rows = page.locator(".cart-scroll [data-testid^=cart-row-]");
					assert.equal(await rows.first().getAttribute("data-testid"), "cart-row-XYZ");
					assert.equal(await page.locator(".cart-scroll").evaluate(el => el.scrollTop),0);
					await page.setViewportSize({width:1600,height:900});
					for (let i = 0; i < 6; i++) {
						await page.getByLabel("Search items").fill(String(800+i));
						await page.getByLabel("Search items").press("Enter");
						await page.getByTestId("cart-row-SKU-"+i).waitFor();
					}
					await page.getByLabel("Search items").press("Escape");
					await page.locator(".catalog").getByText("Synthetic soap",{exact:true}).waitFor();
					const metrics = await page.locator(".cart-scroll").evaluate(el => ({
						height: el.clientHeight, width: el.clientWidth, scroll: el.scrollWidth,
						rows: [...el.querySelectorAll("tbody tr")].map(row => row.offsetHeight),
						visible: [...el.querySelectorAll("tbody tr")].filter(row => row.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom).length,
					}));
					console.log("Cart layout", JSON.stringify(metrics));
					if (process.env.POS_TEST_CAPTURE)
						await page.screenshot({path:path.join(os.tmpdir(),"pos28-cart.png")});
					assert.equal(metrics.rows.length,8);
					assert.ok(metrics.visible >= 6);
					assert.ok(metrics.scroll <= metrics.width + 1);
					await page.setViewportSize({width:390,height:844});
					await rows.first().scrollIntoViewIfNeeded();
					if (process.env.POS_TEST_CAPTURE)
						await page.screenshot({path:path.join(os.tmpdir(),"pos28-mobile.png")});
					assert.ok(await page.locator(".cart-scroll").evaluate(el => el.scrollWidth <= el.clientWidth+1));
					await page.setViewportSize({width:1600,height:900});
					for(let i=5;i>=0;i--) {
						const line=page.getByTestId("cart-row-SKU-"+i);
						await line.getByRole("button",{name:"Remove"}).click();
						await line.waitFor({state:"hidden"});
					}
					await rows.first().getByLabel("Qty").fill("2");
					await rows.first().getByRole("button",{name:"Apply"}).click();
					await page.getByText("Total 323.45 PKR").waitFor();
					await rows.first().getByRole("button",{name:"Remove"}).click();
					await page.getByText("Total 123.45 PKR").waitFor();
					await page.getByLabel("Search items").fill("321");
				}
				await page
					.getByLabel("Items Group")
					.selectOption({ label: "Soap" });
				await page
					.locator(".catalog")
					.getByText("Synthetic soap", { exact: true })
					.waitFor();
				await page.setViewportSize({ width: 390, height: 844 });
				assert.ok(
					await page.evaluate(
						() =>
							document.documentElement.scrollWidth <=
							document.documentElement.clientWidth,
					),
				);
				await page.setViewportSize({ width: 1024, height: 720 });
				await page
					.getByTestId("cart-row-ABC")
					.getByLabel("Qty")
					.fill("2");
				assert.ok(
					await page
						.getByRole("button", { name: "PAY", exact: true })
						.isDisabled(),
				);
				await page
					.getByRole("button", { name: "Apply", exact: true })
					.click();
				await page.getByText("Total 246.9 PKR").waitFor();
				await page
					.getByTestId("cart-row-ABC")
					.getByLabel("Qty")
					.fill("1");
				await page
					.getByRole("button", { name: "Apply", exact: true })
					.click();
				await page.getByText("Total 123.45 PKR").waitFor();
				await page.setViewportSize({ width: 1600, height: 900 });
				await page.getByText("Split payment", { exact: true }).waitFor();
				if (process.env.POS_TEST_CAPTURE)
					await page.screenshot({ path: path.join(os.tmpdir(), "pos16-cart.png") });
				await page.getByRole("button", { name: "Dashboard" }).click();
				await page.getByText("Register overview").waitFor();
				if (process.env.POS_TEST_CAPTURE)
					await page.screenshot({ path: path.join(os.tmpdir(), "pos16-dashboard.png") });
				await page.getByText("Go to billing").click();
				await page.getByText("Total 123.45 PKR").waitFor();
				await page.setViewportSize({ width: 1024, height: 720 });
				await page.getByLabel("Cash received").fill("200");
				await page.getByText("Return change").waitFor();
				await page.getByText("Back to cart").click();
				assert.equal(await page.getByLabel("Cash received").inputValue(), "123.45");
				await page.getByText("Save & Clear").click();
				await page.getByText("Drafts · 1").waitFor();
				await page.getByRole("button", { name: "Dashboard" }).click();
				await page.getByText("Saved drafts", { exact: true }).click();
				await page.getByText("Resume draft").waitFor();
			}
			if (phase === 2) {
				await page.getByText("Drafts · 1").click();
				await page.getByText("Resume draft").click();
				await page.getByText("Total 123.45 PKR").waitFor();
				await page
					.getByRole("button", { name: "PAY", exact: true })
					.click();
				assert.equal(
					await page.getByLabel("Cash received").inputValue(),
					"123.45",
				);
				await page.getByText("Split payment", { exact: true }).click();
				await page.getByLabel("Cash received").fill("100");
				assert.equal(
					await page
						.getByLabel("Amount", { exact: true })
						.inputValue(),
					"23.45",
				);
				await page
					.getByRole("button", {
						name: "Lock Wire amount",
						exact: true,
					})
					.click();
				await page.getByLabel("Cash received").fill("110");
				assert.equal(
					await page
						.getByLabel("Amount", { exact: true })
						.inputValue(),
					"23.45",
				);
				await page
					.locator(".tender")
					.last()
					.getByText("Remove")
					.click();
				await page.getByText("Clear amounts").click();
				await page.keyboard.press("Control+1");
				assert.equal(
					await page.getByLabel("Cash received").inputValue(),
					"123.45",
				);
				await page
					.locator(".cash-suggestions")
					.getByRole("button", { name: "200.00", exact: true })
					.click();
				await page.getByText("Return change").waitFor();
				await page.getByText("PKR 76.55", { exact: true }).waitFor();
				if (process.env.POS_TEST_CAPTURE)
					await page.screenshot({
						path: path.join(os.tmpdir(), "pos16-pay.png"),
					});
				await page.evaluate(() => {
					window.print = () => {
						document.body.dataset.printed = "yes";
					};
				});
				await page.getByText("Save & print").click();
				await page.getByText(/Change returned 76.55/).waitFor();
				await page.waitForFunction(
					() => document.body.dataset.printed === "yes",
				);
				await page.getByText("Close preview").click();
				await page.getByText(/Saved locally/).waitFor();
			}
			if (phase === 3) {
				await page.getByText(/Pending on this device/).click();
				await page
					.getByRole("button", { name: "Receipt", exact: true })
					.click();
				await page.getByText(/OFFLINE COPY/).waitFor();
				await page.getByText(/Change returned 76.55/).waitFor();
				await page.getByRole("button", { name: "QZ Tray" }).waitFor();
				const pdf = await app.evaluate(async ({ BrowserWindow }) => {
					const bytes =
						await BrowserWindow.getAllWindows()[0].webContents.printToPDF(
							{ pageSize: "A4" },
						);
					return bytes.subarray(0, 4).toString();
				});
				assert.equal(pdf, "%PDF");
				await page.evaluate(() => {
					window.print = () => {
						document.body.dataset.printed = "yes";
					};
				});
				await page.getByText("Print receipt").click();
				assert.equal(
					await page.evaluate(() => document.body.dataset.printed),
					"yes",
				);
				await page.getByText("Close preview").click();
				await page.getByText("Cancel unsent sale").click();
				await page.getByText("Confirm cancellation").click();
				await page
					.getByText(/Pending on this device/)
					.waitFor({ state: "hidden" });
				await page.getByRole("navigation",{name:"Register navigation"}).getByRole("button",{name:"Billing",exact:true}).click();
				await page
					.getByRole("button", { name: "Add", exact: true })
					.click();
				await page.getByText("Total 123.45 PKR").waitFor();
				await page
					.getByRole("button", { name: "PAY", exact: true })
					.click();
				assert.equal(
					await page.getByLabel("Cash received").inputValue(),
					"123.45",
				);
				await page.getByLabel("Cash received").fill("200");
				await page.getByText("Return change").waitFor();
				await page.getByText("PKR 76.55", { exact: true }).waitFor();
				await page.getByText("Save pending invoice").click();
				await page.getByText(/Saved locally/).waitFor();
				await page.getByText(dedicated ? "Close cashier shift" : "Close Shift", { exact: true }).click();
				await page.locator(".shift-sheet input").first().fill("133");
				await page.getByText("Confirm closing").click();
				await page.getByText(/Shift closed/).waitFor();
				await syncButton.filter({ hasText: "2 pending" }).waitFor();
				await syncButton.click();
				await syncPanel.getByText("Offline", { exact: true }).waitFor();
				assert.deepEqual((await syncPanel.locator("dd").allTextContents()).slice(-4), ["1","1","0","0"]);
				await closeSync();
				if (process.env.POS_FORCED_CLOSE) {
					await app.evaluate(() => { globalThis.forcedClose = true; });
					await page.context().setOffline(false);
					await page.evaluate(() => window.dispatchEvent(new Event("online")));
					await page.getByText(/Billing stopped/).waitFor();
					await syncButton.filter({hasText:"2 pending"}).waitFor();
					assert.equal(await app.evaluate(() => globalThis.testPosts), 0);
					await page.context().setOffline(true);
					await page.getByText("Lock terminal").click();
					await page.getByLabel("Cashier PIN").fill("2468");
					await page.getByText("Unlock offline").click();
					await page.getByText(/Billing stopped/).waitFor();
					assert.equal(await app.evaluate(() => globalThis.testPosts), 0);
					return;
				}
				if (dedicated && process.env.POS_OFFLINE_SHIFTS) {
					const close = page.getByRole("button",{name:"Close device shift"});
					if (!(await close.isVisible())) await page.getByText("Menu",{exact:true}).click();
					if(process.env.POS_FUND){
                        let code;
                        for(const action of ["Issue","Top Up"]){
                            await page.getByRole("button",{name:"Issue / top up gift card"}).click();
                            const dialog=page.getByRole("dialog",{name:"Gift card funding"});
                            await dialog.getByLabel("Action").selectOption(action);
                            if(code)await dialog.getByLabel("Card code").fill(code);
                            await dialog.getByLabel(/Cash received/).fill("5");
                            await dialog.getByText("Confirm "+action).click();
                            await dialog.getByText(/Saved on this device/).waitFor();
                            code=await dialog.locator("strong").innerText();
                            assert.match(code,/^GC-[A-F0-9]{32}$/);
                            await dialog.getByText("Done").click();
                            if(!(await close.isVisible()))await page.getByText("Menu",{exact:true}).click();
                        }
                    }
                    if (process.env.POS_OFFLINE_CASH) {
						await page.getByRole("button",{name:"Cash movements"}).click();
						const dialog = page.getByRole("dialog",{name:"Cash movements"});
						await dialog.getByLabel("Amount").fill("3");
						await dialog.getByLabel("Remarks").fill("Fuel");
						await dialog.getByText("Submit Expense").click();
						await page.getByText(/Cash movements pending .*1/).waitFor();
						if (!(await close.isVisible())) await page.getByText("Menu",{exact:true}).click();
					}
					await close.click();
					await page.getByLabel("Counted Cash PKR").fill(String(133+(process.env.POS_FUND?10:0)-(process.env.POS_OFFLINE_CASH?3:0)));
					await page.getByText("Save closing on device").click();
					await page.getByRole("button",{name:"Open device shift"}).click();
					await page.getByLabel("Opening Cash PKR").fill("10");
					await page.getByText("Start shift",{exact:true}).click();
					await page.getByText(/Device shifts awaiting sync · 2/).waitFor();
					await syncButton.filter({ hasText: (4+(process.env.POS_FUND?2:0)+(process.env.POS_OFFLINE_CASH?1:0))+" pending" }).waitFor();
				}
				if (process.env.POS_BACKGROUND) {
					const hidden = process.env.POS_BACKGROUND === "tray";
					if (hidden)
						await app.evaluate(({ BrowserWindow }) =>
							BrowserWindow.getAllWindows()[0].close(),
						);
					else await page.getByText("Lock terminal").click();
					await page.getByLabel("Cashier PIN").waitFor();
					const waitForMain = async (predicate) => {
						for (let i = 0; i < 90; i++) {
							if (await app.evaluate(predicate)) return;
							await new Promise((resolve) => setTimeout(resolve, 500));
						}
						throw Error("Background delivery timeout");
					};
					await waitForMain(() => !!globalThis.backgroundAttempts);
					assert.equal(await app.evaluate(() => globalThis.testPosts), 0);
					await page.context().setOffline(false);
					await app.evaluate(() => {
						globalThis.reconnected = true;
					});
					await waitForMain(() => !!globalThis.reported);
					if (process.env.POS_OFFLINE_SHIFTS) {
						await waitForMain(
							() =>
								!!globalThis.closedMarker &&
								globalThis.testMarker !== globalThis.closedMarker,
						);
						assert.equal(
							await app.evaluate(() => globalThis.closedMarker),
							savedMarker,
						);
					}
					assert.equal(await app.evaluate(() => globalThis.testPosts), 1);
					assert.equal(
						await app.evaluate(({ BrowserWindow }) =>
							BrowserWindow.getAllWindows()[0].isVisible(),
						),
						!hidden,
					);
					if (hidden)
						await app.evaluate(({ app }) => {
							app.emit("second-instance");
						});
					await page.getByLabel("Cashier PIN").waitFor();
					assert.equal(await page.getByText("Lock terminal").count(), 0);
					await syncButton.filter({ hasText: "0 pending" }).waitFor();
					await syncButton.click();
					assert.notEqual(await syncPanel.locator("dd").nth(1).innerText(), "—");
					await closeSync();
					const db = new DatabaseSync(path.join(dir, "terminal.sqlite"), {
						readOnly: true,
					});
					assert.equal(
						db.prepare("SELECT count(*) n FROM delivery WHERE complete=1").get().n,
						1,
					);
					db.close();
					continue;
				}
				await page.context().setOffline(false);
				await page.evaluate(() =>
					window.dispatchEvent(new Event("online")),
				);
				await page.getByText(/Waiting for ERPNext/).waitFor();
				if (process.env.POS_MANUAL_RETRY) {
					await syncButton.click();
					await syncPanel.getByRole("button",{name:"Retry invoice"}).click();
					await syncButton.filter({hasText:"0 pending"}).waitFor();
					await closeSync();
				} else {
					await page.context().setOffline(true);
					await page.waitForTimeout(5500);
					await page.context().setOffline(false);
					await page.evaluate(() =>
						window.dispatchEvent(new Event("online")),
					);
				}
				await page
					.getByText(/Changes synced · 0 rows downloaded/)
					.waitFor();
				if (dedicated && process.env.POS_OFFLINE_SHIFTS) {
					await page.getByText(/Device shifts awaiting sync/).waitFor({state:"hidden"});
					assert.equal(await app.evaluate(() => globalThis.closedMarker), savedMarker);
					assert.notEqual(await app.evaluate(() => globalThis.testMarker), savedMarker);
					continue;
				}
				await page.getByText("Submitted · 1").click();
				await page.getByText(/SINV-TEST/).waitFor();
				const printWindow = app.waitForEvent("window", {
					timeout: 6000,
				});
				await page.getByText("Print ERPNext invoice").click();
				const official = await printWindow;
				await official.getByText("Invoice fixture").waitFor();
				const printed = new URL(
					await app.evaluate(() => globalThis.printedURL),
				);
				assert.equal(printed.searchParams.get("name"), "SINV-TEST");
				assert.equal(printed.searchParams.get("format"), "Cash Copy");
				assert.equal(printed.searchParams.get("letterhead"), "Store");
				assert.equal(await app.evaluate(() => globalThis.testPosts), 1);
			}
			await page.getByText("Lock terminal").click();
			await page.getByLabel("Cashier PIN").waitFor();
			if (phase === 3) {
				await page.getByLabel("Cashier PIN").fill("2468");
				await page.getByText("Unlock offline").click();
				await page.getByText("Automatic sync enabled").waitFor();
				await page
					.getByText(/Changes synced · 0 rows downloaded/)
					.waitFor();
				await page.getByText("Menu", { exact: true }).click();
				if (dedicated) {
					await page.getByRole("button",{name:"Close device shift"}).click();
					await page.getByText("Expected 133.45").waitFor();
					await page.getByLabel("Counted Cash PKR").fill("133");
					await page.getByText("Submit closing and lock").click();
					await page.getByLabel("Cashier PIN").waitFor();
					assert.equal(await app.evaluate(() => globalThis.finishedRegister),savedMarker);
				} else if (process.env.POS_FINISH_FROM_MENU) {
					await page.getByText("Finish register", { exact: true }).click();
					await page.getByText("Confirm finish and lock").click();
					await page.getByLabel("Cashier PIN").waitFor();
					assert.equal(fs.existsSync(path.join(dir, "pos-session.bin")), false);
					assert.equal(await app.evaluate(() => globalThis.finishedRegister), savedMarker);
				} else {
					await page.getByText("Finish register", { exact: true }).click();
					await page.getByText("Keep selling").click();
					await page.getByText("Forget ERPNext sign-in and lock").click();
					await page.getByLabel("Cashier PIN").waitFor();
					assert.equal(
						fs.existsSync(path.join(dir, "pos-session.bin")),
						false,
					);
					await page.getByLabel("ERPNext site").fill(site);
					const modal = app.waitForEvent("window", { timeout: 7000 });
					await page
						.getByRole("button", { name: "Sign in to ERPNext" })
						.click();
					await (await modal).getByText("Fixture login").click();
					await page.getByLabel(/Finish this device register/).check();
					await page.getByText("Finish register", { exact: true }).click();
					await page.getByText(/Register finished/).waitFor();
				}
				assert.ok(
					fs.statSync(path.join(dir, "terminal.sqlite.backup")).size >
						0,
				);
			}
			assert.equal(await page.locator("table").count(), 0);
		} catch (error) {
			console.error(
				await page
					.locator("body")
					.innerText({ timeout: 1200 })
					.catch(() => page.url()),
			);
			throw error;
		} finally {
			await app.close();
		}
		if (phase < 3) {
			const remembered = fs.readFileSync(
				path.join(dir, "pos-session.bin"),
			);
			assert.equal(remembered.includes("terminal@test.invalid"), false);
		}
		const db = new DatabaseSync(path.join(dir, "terminal.sqlite"), {
			readOnly: true,
		});
		assert.equal(
			db.prepare("SELECT count(*) n FROM sales").get().n,
			phase >= 2 ? 1 : 0,
		);
		assert.equal(
			db.prepare("SELECT count(*) n FROM carts").get().n,
			// Sealed cashier record retains shift state even after the cart is paid.
			phase >= 1 ? 1 : 0,
		);
		assert.equal(db.prepare("SELECT count(*) n FROM pages").get().n, 8);
		for (const row of db.prepare("SELECT cipher FROM pages").all())
			assert.equal(
				Buffer.from(row.cipher).includes("Sample customer"),
				false,
			);
		db.close();
	}
});
