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
