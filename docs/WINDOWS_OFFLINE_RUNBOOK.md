# Windows hybrid POS rollout and recovery

## Release decision for 0.30.0

Deploy the matching server app and restart workers. No schema additions in this release. Use a disposable profile and register. While online with an empty cart, no drafts and no pending invoices, choose **New customer**, enter a name and mobile, and select a permitted group and territory. Verify that the customer is searchable after sync. If confirmation is lost, search ERPNext before retrying. No customer write is queued offline.

Select a customer and choose **Credit summary**. Check company, currency, invoice permissions, outstanding, overdue and last payment against ERPNext. Unsynced sales are excluded. Switching customers or disconnecting must hide the previous result. Follow the [posted invoice comparison procedure](WINDOWS_FEATURE_PARITY.md#posted-sales-invoice-comparison) before rollout.

**Test site only.** This unsigned build can post real Sales Invoices, POS Invoices, returns and exchanges. A passing test on a simulated site does not establish ledger parity, hardware readiness or a safe production upgrade. Use one disposable opening and one Windows account. Keep real sales on the established POS until the release checks below pass.

The [original cash sale tests](evidence/offline-cash-sale.md) and [invoice recovery tests](evidence/reconnect-print.md) cover earlier versions. Repeat them with the new profile settings. Keep accounting reports, card processing, second-person approvals, complex taxes and unsupported promotions on web POS. Windows supports system printing and interactive QZ Tray receipt copies.

## Register safety in 0.29.0

Deploy the matching server code and restart Frappe workers before testing this installer. No new database fields in this change. Keep the previous encrypted backup on the original Windows account. See the [feature and accounting audit](WINDOWS_FEATURE_PARITY.md) for the supported workflows and release checks.

- A separate web opening may close normally. An active device opening must finish on its own register. A PC without connectivity cannot see an administrator override until it reconnects.
- If **ERPNext closed this shift** appears, stop taking payments on this register. Use **Verify and back up**, retain the original database, and compare each pending request with ERPNext, including cancelled documents and any return and replacement. Keep the pending list until a manager and accounts have reconciled the original opening. Never clear the database, rekey the receipts or reuse the opening on a replacement PC. This build has no automatic transfer for forced closures.
- Use **Disc %** beside Invoice Items to enter an amount per selected unit. Apply the line edit before changing modes. A saved cart retains the equivalent percentage. Review the recalculated amounts after a price list or UOM change.
- A rejected cashier declaration stays pending. Check submitted payment modes, returns, original register, currency and count. Correct the discrepancy under accounting supervision before retrying. The declaration is separate from the official closing.

## Compact invoice table in 0.28.0

Upgrade in place from 0.27.0 with the previous tray process stopped. No server or SQLite migration is required. The latest line stays at the top. List rate appears below the sale rate. The check mark applies row edits and the bin removes a line. A narrow cart uses two lines of controls. Long names, tracking details and large values may expand a row. All edits use the original invoice row index.

Run the packaged scenario with `POS_CART_ORDER=1` and `node scripts/test-installed-pos.mjs reconnect`. Check eight lines at 1600 × 900 and the narrow view at 390 × 844. Verify quantities, UOM, discount permissions, stock, rounding, saved drafts, payment and receipt totals on staging with the intended POS Profile. The release gates below still apply.

## Startup and realtime updates in 0.27.0

Exit the previous tray process and upgrade in place. Keep the Windows profile and SQLite files. No schema or ERPNext change is required from 0.26.0. The first successful catalog refresh writes encrypted page directories. Until then the app can still read older pages at the previous speed.

The unlocked terminal uses compact records to find rows and loads the full details for quoting. Journal sync reuses existing encrypted rows and updates changed lookup entries after SQLite commits. Page directories are still checked and staged for the new snapshot. A baseline sync, incompatible journal or changed scope can require rebuilding the indexes. Locking drops the in-memory indexes. Reopening uses the saved directories.

On a test site, compare cold billing preview after refresh with a subsequent offline restart. Update and remove records, then verify customer price lists, barcodes, available stock, group filters and multiple prices after refresh. Navigate between Billing, Customers, Stock and Prices using the sidebar. Search by customer code, phone and name, then add two products. The latest new line should be first. Edit and remove it and verify the other line, total and receipt order.

## Catalog performance in 0.26.0

No server or database upgrade is required from 0.25.0. The first billing preview reads the encrypted catalog and builds temporary indexes in the unlocked host. A large profile can take longer on this first read and use more memory. Subsequent searches and quotes reuse matching rows. Locking the terminal or publishing a new snapshot invalidates the indexes. The register still reads current carts, sales, payment state and reservations from SQLite.

On staging, compare the initial preview with subsequent barcode searches, customer selection, quantity edits and payment. Check a customer-specific price, multiple matching prices, a discount and reserved stock. Change a price and stock on the server, allow the catalog to refresh, then verify the new quote. Lock and unlock offline and repeat. Preserve the existing data directory when updating.

## Automatic register recovery in 0.25.0

Exit the old tray process, preserve the Windows data folder and upgrade in place. The existing independent register API and SQLite schema 4 are sufficient.

- For a stale Windows registration on a shared ERPNext opening, sign in from Terminal setup using the original account and site. Windows automatically prepares the authorized profile and prompts for the existing cashier PIN. An unlocked cashier can also use **Sign in and enable automatic sync** when the cached profile and grant remain valid.
- The opening, company, profile, warehouse and account must match. The server must allow independent registers. A missing registration in Web mode or a confirmed Finished or Retired register can be replaced with a fresh authorized session. The original credential stays invalid. An active conflicting owner or Ready reservation blocks recovery.
- A device-wide check requires zero pending invoices, saved or active carts, exchanges, cashier shifts, reports and queued device shift operations. Reconcile outstanding work first. Never erase terminal.sqlite to force registration. Background or remembered sessions cannot issue replacement credentials.
- A verified SQLite backup precedes replacement. The original device ID is retained when available. The encrypted registration intent survives a lost response. Retry the same interactive login. Check the existing history, one active replacement and zero duplicate submissions on staging.
- Dedicated ERPNext openings are bound to their original session. Resolve these through shift reconciliation. Recovery does not create new accounting shifts or invent opening balances.
- Run the packaged recovery case in PowerShell with `$env:POS_LEGACY_SHIFT=1`, `$env:POS_RECOVERY=1` and `node scripts/test-installed-pos.mjs reconnect` in a fresh shell.

## Sync details in 0.24.0

- Exit the previous tray process and upgrade in place. The 0.22 realtime endpoints still apply. This update requires no new server changes. Back up before upgrading. Select the status button in the billing header or on the prepared PIN screen to open **Sync details**. Escape closes the dialog without changing payment inputs.
- **Live** means the realtime socket is connected. **Scheduled** indicates the socket is unavailable and scheduled checks remain enabled. **Offline** reflects the Windows network hint. Network availability alone cannot confirm an ERPNext login or delivery. **Syncing** indicates work in progress.
- **Last sync** shows the later of the saved catalog time and the last confirmed invoice upload, using the PC clock. The catalog time comes from the active SQLite snapshot and survives restart. The invoice time survives restart. Current alerts reflect this session. A failed refresh or a notification alone does not change the catalog time.
- **Pending** counts outbound work for all cashiers on this device. It counts each invoice or exchange request once, plus cashier reports and individual device opening and closing requests. A closed shift whose opening has not reached ERPNext contributes two requests. Draft carts are excluded. A catalog notification carries no row counts, so its pending status appears separately. A dash means the value is unavailable.
- **Sync history** lists the latest 100 events on this device since upgrading, newest first. Use **Errors only** to find past failures even after recovery or restart. Consecutive matching failures less than one minute apart share a count and the latest timestamp. History uses Windows encryption in SQLite. It is diagnostic information, not an accounting audit log. Preserve the database if a History alert appears.
- **Overview** shows current work. Unlock as the cashier and connect to retry a pending invoice, return or exchange by its original request ID. Check rejected documents in ERPNext first. Retry shift work in queue order, including dependent reports. Finish pending work and carts before retrying the catalog. Historical entries cannot resubmit a completed sale.
- Active errors show a timestamp and a suggested action. Check the original invoice before retrying an uncertain submission. The PIN screen uses aggregate counts and fixed messages. It never displays customer records, server tracebacks, credentials or invoice payloads.
- On staging, save a sale offline and close the cashier shift. Check one invoice and one cashier report. Restore connectivity with POS locked, then verify zero pending and the upload time. Test a failed catalog request followed by a successful retry. Confirm that the previous catalog remains available and the catalog alert clears on success.

## Live catalog updates in 0.22.0

1. Deploy this revision to the ERPNext site and run `bench --site <site> migrate`, `bench build --app posawesome` and `bench restart`. Check that Frappe realtime is running and the HTTPS reverse proxy accepts WebSocket upgrades at `/socket.io/`. Exit the previous tray process and install the matching Windows build in place.
2. Sign in once with the original account and enable automatic sync. On sites served through a domain alias, prepare the assigned register again so the protected session records the Frappe site namespace. The connection stays on the configured HTTPS origin. An expired or forgotten session needs a new login.
3. A committed Item, Customer, Item Price or stock document change sends a content-free signal. The host groups signals received within 650 milliseconds and requests a profile-scoped refresh using the existing change journal. Connection recovery also requests a refresh. The same flow works at the PIN screen and in the tray. The app keeps the last complete SQLite catalog until publication succeeds.
4. Finish active sales, payment, drafts and queued uploads before checking changes. An active checkout keeps its original values. The ten-minute check remains a fallback for missed signals, direct database writes that skip document hooks, older sites and unavailable WebSockets. The signal does not guarantee instant visibility or reserve inventory.
5. On a test site, record baseline values, then separately change the item name, customer name, selling price and warehouse stock. Verify each update without **Refresh now** in billing, then repeat while locked and in the tray. Disconnect after the refresh and verify the same records offline. Check that cancelled writes never appear. Reconnect during a test sale and verify its price, quantity, payments, stock and receipt.
6. For the packaged desktop signal test in PowerShell, set `$env:POS_REALTIME=1`, run `node scripts/test-installed-pos.mjs reconnect`, then clear the variable. This test injects the host notification and exercises the catalog and UI against simulated ERPNext responses. Verify an actual site event separately.

## Windows sign-in and locked catalog refresh in 0.21.0

1. Exit the previous tray process and install 0.21 in place under the Windows account used by the register. The installer registers the quoted executable path with `--pos-tray` in that user's Run key. Uninstall removes the matching entry. A portable copy does not register startup. The existing 0.20 server and SQLite schema are compatible.
2. Sign in to Windows. Look for POS in the notification area. The billing window stays hidden until you select **Open POS** or launch POS normally. If the saved ERPNext session has expired, open the app and sign in again. Explicit exit stops sync until launch or the next Windows sign-in.
3. With a prepared active register and remembered session, the host checks the catalog on startup, lock, wake and every ten minutes while locked. **Sync now** requests an earlier check. Pending writes take priority. Resolve drafts, unfinished carts and review items on the original device before expecting a new catalog. Offline or interrupted refresh leaves the last complete catalog available.
4. The host refreshes items, customers, prices, stock and related settings using the same journal and fallback as the foreground. It preserves PIN expiry, failed attempts and lockout when publishing. It cannot add cashier access or extend an offline grant. If profile or cashier access changes, sign in and prepare again.
5. On staging, change one record in each resource and check the tray status. Disconnect, open the PIN screen and verify the four new values offline. For the simulated packaged test set `$env:POS_TRAY_START=1` in PowerShell, run `node scripts/test-installed-pos.mjs reconnect`, then clear the variable. This checks the hidden launch argument and encrypted database, not the actual Windows sign-in.

## Background delivery in 0.20.0

- Finish any previous installer upgrade by choosing **Exit POS and stop sync** before running the next installer. The 0.20 upgrade from 0.19 uses the same server endpoints and SQLite schema.
- Prepare the register and enable automatic sync with the original account. **Lock terminal** leaves the PIN screen visible. With a saved session, **X** locks the terminal and keeps POS running in the Windows notification area. Click the tray icon or launch POS again to show the locked window. Right-click for **Open POS**, **Sync now** and **Exit POS and stop sync**. Hover for delivery status.
- While locked, a separate in-memory HTTPS session sends existing invoices, returns, exchange pairs, cashier reports and device shifts from the protected SQLite queue. It checks the saved account and register scope, preserves the captured grants and request IDs, and waits for acknowledgements. Unlocking or starting a login interrupts background work. A previously sent request may still complete. Check the original invoice before taking corrective action.
- In 0.20 catalog refresh requires the foreground. PIN access, new sales, printing and manual review still require the foreground in 0.21. If the saved session expires, sign in again. Forgetting the sign-in removes the saved session. Retries back off during outages. No worker runs after explicit exit, Windows sign-out or shutdown. For 0.20 start POS manually after reboot. Installed 0.21 starts on the next Windows sign-in. Keep the PC awake for continuous delivery.
- On a test site, disconnect, save an invoice and close the window. Restore connectivity and verify the submitted document before reopening POS. Repeat from the PIN screen and check the cashier counts and register. For the packaged simulation in PowerShell, set `$env:POS_BACKGROUND='lock'` or set `$env:POS_BACKGROUND='tray'` with `$env:POS_OFFLINE_SHIFTS=1`, then run `node scripts/test-installed-pos.mjs reconnect`. Clear both variables afterwards.

## Offline device shifts in 0.19.0

1. Complete the server deployment and dedicated register preparation below while online. Re-prepare an upgraded register once with the matching server to cache payment modes and opening balances. Check the cashier PIN, computer clock, POS Profile cache age and access expiry before disconnecting. Legacy shared registers keep their existing rules.
2. Finish carts, exchanges, parked drafts and active cashier shifts for every cashier on this PC. While offline choose **Menu → Close device shift**. Enter actual counts per mode and currency, including zeros, then **Save closing on device**. The local estimate includes the device float and recorded tenders. ERPNext computes the official reconciliation later. While connected you can also choose the local closing option to keep using the terminal.
3. Choose **Open device shift**, enter the new float and select **Start shift**. Repeat within valid offline access. Each new opening has its own permanent POSA-OFF identifier. Web and other devices keep their own shifts. Do not copy a live register to another PC.
4. For version 0.19 leave the app open and unlocked on reconnect. Restore the original ERPNext sign-in if needed. The encrypted SQLite queue replays each opening, invoices, exchanges, cashier reports and device closing in sequence. Keep the database and its protected keys until **Device shifts awaiting sync** disappears and invoices are acknowledged. In 0.20 the tray worker can deliver these records while locked. If offline access expired, sign in online with the original account to reconcile.
5. If ERPNext rejects an invoice, check the original request and resolve the cause before retrying. Changed permissions, payment modes, expired replay grants or stock conflicts may need administrator review. Never delete the queue or recreate sales by hand. Confirm the original timestamps in site time, one submitted closing per completed register, actual counts, stock and ledger entries on a staging site.
6. For the simulated Windows reconnect test run `$env:POS_OFFLINE_SHIFTS=1` then `node scripts/test-installed-pos.mjs reconnect` in PowerShell. Clear the variable before testing the regular online close.

## Separate ERPNext shifts in 0.18.0

- Back up the site and the complete app data directory. Deploy the matching revision, run `bench --site <site> migrate`, `bench build --app posawesome`, and `bench restart`. Confirm **Device Register Session** exists on POS Opening Shift. Upgrade the app in place.
- Finish any existing shared 0.17 register using the original device, including pending invoices, drafts and local counts. These sessions retain their original opening and closing rules. Never move an unresolved sale to a different shift. An old exclusive assignment still needs the original operator or the documented recovery procedure.
- On the upgraded server, sign in on a clean Windows register. Select an authorized POS Profile, enter the opening float per method in company currency, click **Open device shift**, then **Prepare this profile**. No web opening is required. Signing in again discovers the existing opening by register ID. A profile without offline PIN access must be configured before billing.
- Record cashier shifts and counts locally as before. These are sub-shifts within the device opening. Avoid counting the same float twice. The official closing uses the device opening float and ERPNext payment records. Finish cashier shifts, sync each cashier and clear drafts on this device only.
- When online use **Menu → Close device shift** or the setup screen for this register. Review the server invoice count and expected balances. Enter actual counts in the displayed tender currencies and select **Submit closing and lock**. Refresh the summary if totals changed. If the response is lost, sign in on the same installation to reconcile before retrying. Version 0.18 requires connectivity for official opening and closing. See the offline workflow above for 0.19.
- Test with a web opening and two separate Windows installations on the same account and profile. Check all three opening names differ. Disconnect A and record a sale. Close and reopen web and B. Confirm their closings exclude A. Reconnect A, verify the sale submits once under A's original opening and reconcile A. Check both invoice modes, change, returns, non-cash tenders, shift totals and printouts. Repeat interrupted opening and closing responses. Browser tabs still use the existing web shift rules.
- Lost device registration retirement is a recovery action. Reconcile any offline records before manually closing an orphaned opening. Never use retirement as routine closing.

## Legacy shared registers in 0.17.0

1. Back up the site and each device. Deploy the matching server and web revision, run `bench --site <site> migrate`, `bench build --app posawesome` and `bench restart`. Check **POS Device Register** and the **POS Register** field on Sales Invoice and POS Invoice. Reload web assets. Keep the existing POS Profile and one open ERPNext shift for that user.
2. Install the new Windows build with the same Windows account. Sign in, check **Independent register** and select **Prepare this profile**. Enter the offline cashier PIN. A legacy exclusive assignment must first be upgraded on its original PC. Cancel an old Ready reservation via Safe Refresh. Older servers still use the exclusive workflow below.
3. Repeat on a second installation. Run web and both PCs together. Never clone the SQLite folder onto another till. Each installation retains its device ID across finished sessions. A new session receives a new register ID and secret. The opening remains the accounting scope, while local cashier shifts, carts, outboxes and counts are device-specific. Browser tabs share a browser storage label. It grants no authority.
4. Post distinct test sales from all three. Compare POS Register on each submitted invoice with the device register or browser label. Disconnect one PC, sell on the other tills and reconnect. Verify one submission per request, stock and coupon conflicts, cashier counts, returns and exchanges. The server cannot see an offline cart or guarantee the last unit to two disconnected tills. Resolve conflicts before closing.
5. Finish only when retiring a register session or preparing for final ERPNext closing. For each cashier resolve carts, sync invoices, close local shifts and sync the counts. On each device choose **Menu → Finish register → Confirm finish and lock** online. Alternatively lock, sign in and choose **Finish register**. Retry interrupted requests on the original PC. Refresh closing totals in ERPNext after the last upload. Active device registrations block final closing and cancellation, even when a PC is offline. Web billing stays available throughout.
6. For a lost PC, isolate it, revoke the ERPNext login and reconcile backups. A System Manager can open its active **POS Device Register** and select **Retire lost device** with a reason and the full register ID. Retirement blocks further uploads with that credential. It cannot recover unsent sales or immediately stop disconnected billing. Preserve the device for reconciliation. Never recreate uncertain sales without checking their request IDs.

The shared controller, preparation and handover modules keep registration inside the trusted host. Browser invoice construction adds an informational label. The server authenticates native writers and stamps both invoice types. The Safe Refresh service releases only a matching legacy pause after confirmed conversion. No change to profile pricing, stock policy, payment calculation, receipt formatting or invoice replay identity is required.

## Online and offline operation

Use the matching app and ERPNext server revision. The Windows host connects to ERPNext over HTTPS. It never connects to the server database. Windows migrates terminal.sqlite to schema 4 on first launch. Server install and migrate attempt MariaDB journal setup automatically.

- Sign in once after upgrading and enable automatic sync for the assigned opening. Direct activation also remembers the validated ERPNext session. On lock or restart, use the prepared cashier PIN. Once online the host checks the saved site, user, profile and opening ownership before it resumes posting. Local billing works within the existing PIN and cache limits while offline. From 0.20, queued writes can sync at the PIN screen and in the tray.
- Windows protects the session in `pos-session.bin` in the application data folder. The app does not store the ERPNext password. The local copy lasts up to 30 days, subject to earlier cookie expiry, ERPNext logout or revocation. It belongs to the same Windows account and machine. Treat it as sensitive and exclude it from transferable backups. **Menu → Forget ERPNext sign-in and lock** removes the local copy. Release also removes it. Use ERPNext to revoke a lost device's server session.
- With an authenticated session, checkout saves to SQLite first, then tries to send the sale. Pending work retries on reconnect, focus and the periodic timer. A request in review needs reconciliation. The exchange pair keeps its dedicated endpoint and identity.
- The app checks whether to refresh the catalog every 12–15 seconds. A catalog comparison is due every ten minutes, after connecting or on network recovery. Select **Refresh now** for an earlier refresh. Changes to the register during download, active or parked carts and pending invoices defer publication. An active local cashier shift alone does not prevent refresh.
- Existing SQLite pages remain usable while the next catalog downloads. Only a complete snapshot for the original user, opening, company and profile may replace them. The footer shows the last successful save time. Failed network refreshes retry after about a minute. Re-prepare if the profile, opening or access changes. A refresh does not extend the unlocked session.
- Under Items or Customers enter a query and select **Check ERPNext**. A read-only preview shows up to 20 matches, including warehouse stock for items. Server stock can differ from local availability due to pending transactions. Use **Refresh now** before selling a newly added item or using a new customer. Prices, taxes and payment options use the same complete local snapshot for every line.
- The initial preparation and first refresh after enabling the journal establish a baseline. Later refreshes read a checkpoint and fetch only affected records and their dependencies. **Changes synced · 0 rows downloaded** means the journal path ran without downloading any catalog rows. **Catalog updated** indicates baseline or compatibility mode.
- The server still checks opening, POS Profile, configuration, promotions and cashier grants. Local staging reads the previous catalog and rebuilds encrypted page indexes. Only new or changed record payloads are encrypted and inserted. Publication removes retired rows in the same transaction. The cursor and staged pages become active together. Payment mapping or currency changes refresh their respective resources. Moving a customer or item back into scope can reload related prices. Changes to hierarchy or price-list scope, a new journal, more than 256 missed batches or over 2,000 related prices in a page require a baseline. Version 13 or missing triggers use page comparison. Earlier servers use full preparation.

### Enable changed-record sync on a disposable MariaDB site

Deploy the matching server code including the new Python modules. Back up the site and use a maintenance window. Run from the bench directory after replacing SITE. The installer needs MariaDB table and trigger privileges. Existing valid installations keep their journal and checkpoint. On setup failure check Error Log for POS catalog journal unavailable. Native refresh falls back to page comparison.

```sh
bench --site SITE migrate
bench build --app posawesome
bench restart
bench --site SITE execute posawesome.posawesome.api.offline_sync.terminal_journal.installed
```

Check that the last command returns true. Install Windows 0.18.0 and run **Refresh now** twice while signed in with an empty cart and no pending work. Inspect the server requests. An idle second refresh should call checkpoint with no catalog page requests. Change one Bin quantity via a stock transaction, change a selling price and a rule target, then disable a customer. Verify the next refresh calls changes and compare the affected records with ERPNext. Test a rollback, a renamed item, a deleted price, concurrent writes, a group filter change and a disconnected refresh. Check actual query times and ERP write latency before rollout.

The site-local `posa_terminal_changes` table holds keys and dependencies, including customer identifiers. Protect it like other site data. Triggers run in the source transaction, including direct Bin updates. An hourly scheduler job drains pending events when tills are idle. Monitor scheduler health and disk space. A missing journal table with triggers still active can block ERP writes. Always remove triggers before dropping the table. Truncation, backup restores and changes outside tracked tables can bypass tracking. After a restore or bulk table replacement, recreate the journal with uninstall then install and refresh each till.

To prevent automatic setup on future migrations, set the site configuration flag `posa_disable_terminal_journal` to 1. To disable existing tracking during maintenance, run `bench --site SITE execute posawesome.posawesome.api.offline_sync.terminal_journal.uninstall` before rolling back the code. This drops the POS sync triggers and journal only. Keep SQLite, queued invoices and the opening intact. The next refresh uses the compatibility path.

### Register verification for 0.16.0

- Use the sidebar to switch between Billing, Customers, Stock and Prices. Add an item and open Dashboard. Return to Billing and verify the same cart and total. Dashboard counts cover the cashier and opening on this device. Check company figures in ERPNext.
- On desktop, verify catalog, invoice and payment side by side. On narrow screens, use PAY to reach payment. Check exact cash, change, split amounts, locked tenders, credit if allowed, keyboard shortcuts and receipt printing. Use Back or Escape to edit the cart.
- In a disposable opening save an offline sale, then reconnect. Verify the invoice and its payment move from pending to submitted once. Compare per-method totals in each currency. Check returns and shift closing. Follow the register procedure above.

### Payment and storage verification for 0.15.0

1. Confirm the default profile method opens with the full total. Enter a partial amount and add another method. Edit either value and verify the remainder follows. Lock one amount and confirm editing another leaves it alone. Test Clear amounts, Exact amount and the cash suggestions.
2. For a 123.45 sale enter 200 cash. Check the change of 76.55 in payment and on the local receipt, including QZ output. Confirm a single net payment of 123.45 in the outbox, ERPNext, tender reports and shift closing. Bank overpayment must be blocked. Verify credit, partial credit, discounts, taxes and supervisor checks with the actual profile. Keep gateway authorization, M-Pesa, gift cards, loyalty and cross-currency tenders on web POS.
3. Use Ctrl + 1 through 9 for methods, Ctrl + Enter to save or Ctrl + Shift + Enter to save and print. Escape returns to the cart. A printer failure must be recovered by reprinting the saved receipt.
4. Check the schema upgrade on a disposable copy with pending work. Compare catalog_rows ciphertext before and after a no-change refresh and a one-item edit. Confirm the other records survive reordering. Interrupt a refresh, restart, and verify prior catalog and invoice availability. Allow disk space for the pre-upgrade backup and temporary staging.

The Windows changes in `snapshots.cjs`, `vault.cjs` and `cutover.cjs` cover transactional record reuse, Windows-protected key storage and backup. `settlement.ts` and `checkout.ts` own the reusable tender calculations and local change receipt. `CashSale.vue`, `PosCatalog.vue` and `LocalPilot.vue` handle checkout, search and visual layout. `hooks.py` and `terminal_journal.py` handle automatic journal setup. Tests live in `terminalFeatures.spec.ts`, `cutover.test.cjs`, `prepared.cjs` and `test_terminal_changes.py`. The Windows package manifests identify this build.

### Implementation map for 0.14.0

- `terminal_journal.py` and `hooks.py` manage MariaDB triggers, retention and cleanup. `terminal_changes.py`, `terminal_delta.py` and `bootstrap.py` provide authenticated windows, shared opening checks and protocol negotiation.
- `customers.py`, `item_processing/search.py`, `offline_sync/items.py` and `offline_sync/stock.py` share the existing profile filters, projections, units, tax flags and stock aggregation.
- `changes.mjs`, `prepare.mjs` and `controller.mjs` merge and publish the new generation through the host-neutral storage interface. `transport.cjs` exposes the two POST requests. `CashSale.vue` shows the active path.
- Desktop package manifests, `verify-windows-offline.mjs`, `prepared.cjs`, `terminal.test.cjs`, `test_terminal_changes.py` and `test_offline_sync_bootstrap.py` cover packaging, protocol and regression checks.

### Test session recovery and changes

1. Lock and reopen with the same PIN, then exit and restart. Confirm automatic sync resumes without a login prompt. Revoke the test session in ERPNext and confirm a new sign-in is required for online work. Forget the account from Menu and confirm PIN-only local use still works.
2. Run two unchanged refreshes and check the downloaded count. Change one stock balance, add a customer and disable another. Check that only the affected rows are downloaded and the disabled customer disappears. Compare rates, UOMs and stock with web POS before posting.
3. Confirm the old terminal cannot upload after a shift transfer. Never copy the session file to another installation.

### Test a network interruption

On a disposable site change one item and one permitted customer. Verify direct results and compare the saved catalog before and after refresh. Disconnect during the customer download. Search the last saved catalog, bill once, restart and confirm the pending receipt. Reconnect, sign in if needed and verify a single submitted invoice before checking the refreshed stock. Run another refresh during cart entry and verify the cart and quoted totals are preserved. Verify a retired terminal cannot make a live lookup.

## Windows sales screen

Use the same Windows account for upgrades. Close the app and back up its complete data folder before installing. Resolve pending work and drafts before upgrading. Deploy the matching server revision and restart bench before preparation. Sign in again and prepare a fresh snapshot with the current checkout protocol. Keep the same user, profile and opening. Do not repeat a completed handover. Never downgrade with pending work.

After activation, use **Unlock offline** with a prepared cashier PIN. Lock first if the setup screen remains open. If the **Billing is disabled** banner appears, check the opening and prepare the independent register online.

1. Choose **Customer Details**, search and select a customer. Use **Items** to search by code, barcode or name, filter by group, switch between List and Card and page through the prepared catalog.
2. Rates preview a single stock unit at the customer's effective price list. A dash indicates that a quote is unavailable. Select an item for details. Enter a quantity with up to six decimals where both UOMs permit it and add the item. Review the actual quote in the cart. Apply one line edit at a time. **Reload cart** discards unapplied edits.
3. **Save & Clear** parks the current sale in the encrypted cashier record. **Drafts** resumes it only into an empty cart for that cashier and opening. A parked draft does not reserve stock. Review prices and availability again on resume. **Cancel Sale** requires confirmation and discards only the active unpaid cart.
4. Choose **PAY**, verify the net, tax and total, check each eligible payment account and the balance due. **Save pending invoice** queues the sale. When automatic sync is enabled the app can submit it immediately. Use the pending and submitted lists for receipts, reconciliation and reprints.
5. Check all cashiers' drafts before release. The device cart count includes parked drafts. Never clear the data folder to reset a count.

## Everyday use and offline checks

1. Deploy the matching backend and web assets together. Run `bench build --app posawesome` and `bench restart` after updating the test bench. Use an open shift with cashier PIN access configured.
2. For legacy servers only, reconcile the web queue and drafts and close every web till on this opening. In Windows sign in, check **Activate Windows billing directly** and select **Prepare this profile**. The checkbox is an operator confirmation. Windows cannot inspect another browser's IndexedDB. If unsure, use the checked Safe Refresh transfer below.
3. Restart disconnected and unlock with the PIN. No repeated transfer is needed for the same active assignment. The profile limits access to 1–168 hours (default 24). Refresh online before expiry and after shift, permission or profile changes. Sign in to enable automatic sync. Official ERPNext opening and closing, Sales Order lookup and final exchange posting need connectivity.
4. Compare automatic search for item code, barcode and customer phone, keyboard selection, the profile's date control and default and split tenders with web. Changing the cart, customer or date may remove an applied offer. Check the new totals.
5. Prepare with POS Coupon read access. Disconnect, test a promotional coupon, item/group/brand and transaction thresholds, percentage and fixed discounts or a simple free product. Test a repeated code and a different customer. Use one supported POS Offer per sale. ERPNext rechecks validity and usage on sync. An expired or changed offer or another disconnected device using the same code may require reconciliation. Never issue a second invoice to clear a failed sync.
6. Test a below-cost sale with a regular PIN and with the active supervisor's PIN and a reason under the supervisor override policy. Only a signed grant with supervisor authority permits the offline override. Check rejection after authority is removed on the server. Do not share PINs.

## Cashier shifts on a prepared terminal

1. With the network disconnected, select **Open Shift** before the first transaction. Record the actual opening balances by payment method. Existing billing remains available before the first local shift. Earlier sales are excluded from these counts.
2. Sell, park and resume a draft, restart under the same PIN, then settle the cart. Choose **Close Shift**, enter counted balances including opening float, and confirm. Check the difference for each tender. The count includes pending payments. Sales and returns stop for this cashier until **Open Shift**. A closed count prevents cancellation of included unsent sales.
3. Start another local shift offline within the PIN grant period. On reconnect, enable automatic sync for each cashier. The encrypted cashier record holds pending counts until the linked sales have been acknowledged. Active shifts and unsent counts block release and contribute to the device cart count.
4. Verify one count comment per local shift on the original POS Opening Shift. These are cashier declarations. They exclude other PCs, other cashiers and ERP-only cash movements. Check the actual ledger and reconcile differences before releasing Windows and submitting the official closing in ERPNext. Do not recreate a failed exchange or delete a blocked count.

## Promotion and exchange scenarios

- Try a mixed Item Code price discount on two codes with a shared minimum and maximum quantity. Change the UOM and verify the combined stock quantity below, inside and above the bracket. Use percentage or amount discounts without UOM restrictions, value conditions or scripts.
- Try a recursive Give Product offer with an offset of one and an interval of three. Eight qualifying stock units with rounding down should grant two gifts for a base gift quantity of one. Fractional gifts, replacements and unsupported combinations require web review.
- For an offline exchange use an eligible, fully cash-paid Sales Invoice already synced from this cashier and opening. Use the same customer and currency. Test positive difference, even exchange and credit. The original must have no previous return, tracked product, order, free item or header discount. Do not pay cash for excess credit. Check pending receipt and stock reservations, interrupt sync and retry with the same ID. Confirm both invoices and the allocation in ERPNext.

## Checks for the 0.13.0 test site

- Compare one known item with web POS, then apply a below-cost discount. A list price alone does not authorize a sale. Verify the configured missing-cost, warning and blocking policies. Never disable the policy to make checkout pass.
- Compare Sales Invoice and POS Invoice profiles separately. Test fractional stock, whole units, one valid batch per item and matching unique serial numbers. Check expiry, stock reservations and rejection of duplicate serials. Use web POS for split batches, batch price overrides and unsupported promotions.
- Split exact payment across eligible cash and bank accounts in the profile currency. Confirm bank settlement separately. Test full or partial credit only on permitted Sales Invoice profiles with a named non-default customer. Verify receivables, tender totals and closing in ERPNext. A local receipt cannot confirm server acceptance.
- Enable sync before selecting an existing Sales Order. Check customer, warehouse, remaining lines, rates and total. Use web POS for advances, additional order discounts or mismatches.
- For a cash Sales Invoice submitted from this opening, enable sync, empty the cart, resolve drafts and select **Submitted → Sales Return**. Enter quantities in the original selling units. Set skipped lines to zero, review the refund and confirm. Wait for the submitted credit note before paying out. Try a second partial return after sync. Verify remaining quantities, negative tax, original rate, cash limit and stock in ERPNext. Repeat with the network off using a submitted sale saved on this device by this cashier in this opening. Check the return period, a partial single-batch line, a complete serial line and a permitted named customer credit note for split tender. A queued return needs server verification. Keep repeat item codes, foreign currency, sales orders, free units, header discounts and mixed cash payouts on web POS.
- Compare a transaction discount below and above its threshold using a tax-exclusive template. Check the combined item and invoice discount against the profile limit and buying cost. Compare the receipt with the submitted document. Test a cross-item gift with and without stock. Gifts need simple stock units and a profile that already permits zero-cost promotional lines without a cost guard. Never turn off controls for a promotion. Use web POS for gift cards, scripted rules, cumulative rules or unsupported mixed conditions, and transactions with tax-inclusive header discounts.
- Open a pending or submitted **Receipt copy**. Choose **QZ Tray** and approve the local connection when prompted. Use a trusted local installation listening on the secure default port 8181. Review the profile printer or explicitly choose a printer, then select **Print via QZ**. Verify paper width, currency, discount, tax, copy label and totals. This prints the local preview with interactive approval. Use **Print ERPNext invoice** for the official template and letterhead. If QZ fails, check the print queue before using system print. No automatic retry.
- Compare **My payments** with this cashier's local receipts by currency and payment mode. Returns subtract from payments and exchanges count the cash difference. Pending amounts include uncertain requests. This view excludes other devices, non-payment balances and opening cash. Complete reconciliation and closing in ERPNext.
- For exchange, build the replacement for the same customer and select the original in submitted history. Verify the cash difference or remaining customer credit before preparing. Preparation locks the cart. Select **Save offline exchange** to persist both documents together. Sign in for sync when online. On interruption reopen the same cashier session and recover the same request. Verify one credit note, one replacement and the allocation in ERPNext. If rejected, stop and reconcile with an administrator. Never clear the database or create a second request.

### Implementation map

- `desktop-pilot/auth.cjs` protects the session and restores it to the site partition. `terminal.cjs` and `transport.cjs` expose the named session and catalog operations. The package and lockfile identify 0.13.0.
- `controller.mjs` validates resumed sessions and passes the old catalog to `prepare.mjs` for row reuse. `terminalHost.ts` and `CashSale.vue` handle reconnection, forgetting the local session and download counts. Other hosts supply their own protected session storage.
- `offline_sync/bootstrap.py` enables the new protocol and `terminal_delta.py` compares authorized records. The bootstrap and cutover Python tests, `terminal.test.cjs` and `prepared.cjs` cover scope, references, interruption, restart and release.

- The shared terminal controller schedules safe snapshot publication and verifies ownership. TerminalHost declares the operations for desktop and future mobile adapters. TerminalPanel requests the short session handoff. CashSale coordinates retries and PosCatalog separates live previews from local results.
- Desktop terminal and transport allow only the named host operations and authenticated requests. Vault separates open carts from shift records. The server's terminal_cutover lookup uses the assigned profile, item search, stock service and customer permissions.
- Packaged tests cover PIN handoff, lookup, interrupted refresh, local billing and reconnect. The backend cutover tests check lookup scope and field filtering.

- CashSale.vue and PosCatalog.vue handle invoice search, customer and pricing panels, shift counts and quick actions. Reload cart and backup are under Menu.
- shifts.ts records cashier counts and uploads them after reconciliation. terminal_cutover.py verifies the assigned writer, signed grants, invoice scope and duplicate shift reports.
- promotions.ts and checkout.ts evaluate mixed quantity brackets and repeated gifts. bootstrap.py prepares the rule fields and invoices.py rechecks gift quantities.
- replay.ts and controller.mjs route exchange pairs through the dedicated exchange API. vault.cjs persists pending pairs and strips credentials after acknowledgement. transport.cjs allows authenticated shift reports.
- terminalFeatures.spec.ts, prepared.cjs and the Python cutover, bootstrap and invoice tests cover the new cases.

- Shared totals calculates sale and refund taxes and groups cashier payments. Pricing rule sync marks conditions without delivering server expressions. The source endpoint returns original rows, remaining quantities and the ERP refundable limit.
- The optional printer interface keeps desktop QZ code out of shared checkout and mobile hosts. The desktop runtime loads the tray adapter on demand. Electron allows only the secure local QZ socket in addition to packaged assets. The QZ declaration describes connection options.

- Shared terminal checkout, settlement, tracking and sources handle quotes, tenders, inventory and source validation. Controller and replay route authenticated requests and check the invoice type. CashSale and PosCatalog expose those operations.
- Desktop transport restricts ERP endpoints. Vault and snapshots persist scoped return and exchange state in SQLite. Auth selects the submitted document type for printing. Desktop package files identify this build.
- Offline sync bootstrap provides profile settings. Invoices checks source permissions, writer ownership and exchange recovery. Frontend, host, packaged and Python tests exercise these boundaries.

## Before enrollment

1. Back up the ERP test site. Deploy this revision of both the backend and web frontend. Run the normal bench migration on the test site to install POS Terminal Cutover, rebuild POS Awesome assets and restart the services. Confirm the site has the invoice submission ledger, working cashier PIN grants and HTTPS. Never test against live credentials.
2. Use the original till, browser profile and authenticated site with an open shift. A new till also needs its first opening in the web POS. Finish all exchanges, invoices, payments, cash movements, customer writes and pending sync. Review uncertain requests and drafts by request ID. Resolve every saved cart and submission journal in its original runtime, including other users and tabs. Cancel only verified unsent training entries.
3. For an existing Windows pilot, preserve the entire original Windows user data folder while the application is closed. Resolve pending work in its original opening before changing sites or profiles. The new version opens existing sales in recovery mode until activated. Avoid creating pending work in both runtimes.
4. Compare the site, company, profile, opening, warehouse, customer list, currency, price list, taxes and cash account. Compare a sample sale, discounts, UOM, stock, payment totals and a printed receipt on a test till. Verify scanner, keyboard, printer, screen scale and language. No browser database, cookies, PIN grants, passwords or preferences are imported. Reapply any display preferences manually. An inaccessible former installation requires recovery before transfer.

## Legacy exclusive mode only — optional checked transfer through Safe Refresh

1. Close other POS tabs and copies, including remote shells on other machines. Same-origin Web Locks can detect cooperating tabs only. A disconnected legacy application can still accumulate unsent work. Keep it shut. The server checks the writer for invoices linked to this opening.
2. On the original web till open **Safe Refresh**. The normal refresh remains available. When all counts are zero choose **Transfer to Windows** and **Pause and hand over**. Safe Refresh runs again, flushes writes and examines recovery data. Do not clear the cache. The web till saves a pause marker and requests a server reservation. Keep the original browser profile available. If a request is interrupted, check ownership online before continuing.
3. Within 15 minutes, sign into the Windows app as the same terminal user and confirm the displayed scope and counts. Select **Activate Windows billing directly** and choose **Prepare this profile**. Activation requires fresh online preparation and verified local backup. Without activation the app still supports catalog access and recovery. If the reservation expired, check and resume on the web till and run preflight again.
4. Lock, then unlock using the prepared cashier PIN. Confirm the recovery-only warning is gone. Review existing pending sales before enabling automatic sync. Sign in to enable delivery for that unlocked session. Submit a disposable test sale offline, restart, reconnect and verify exactly one ERP invoice, expected ledger and stock effects and the official print format. Compare cash and closing totals before any wider rollout.
5. The assignment belongs to one opening. **Release it before closing that shift.** Do not bypass the close guard or start another opening while unresolved work exists.

## Legacy exclusive mode only — stop or roll back

- Before activation, **Check and resume web till** cancels a ready reservation. If Windows reports an interrupted activation, retry with the same installation. Do not activate a second machine.
- After activation, stop entering sales. Resolve device-wide carts and pending invoices, including other cashiers. Check server invoice names, receipts, stock and payments. Use **Verify and back up** while unlocked. A pending or uncertain submission blocks release. Never delete the database, clear old queues or downgrade to make a count disappear.
- Lock Windows, sign in online again to the original opening, check the counts, select **Stop Windows billing** and **Release opening**. The app verifies a new backup and disables selling locally before it asks ERPNext to release the writer. Retry interrupted release from the same installation. When confirmed, choose **Check and resume web till** in the original profile. Verify the original till before closing or switching.
- If offline, if a grant expires, or if storage cannot be read, preserve all files and use a compatible recovery build. A server administrator must reconcile any lost terminal separately. Use emergency recovery only when the installation is retired.

## Legacy exclusive mode only — lost, corrupt or uninstalled Windows terminal

Stop the old device and isolate it from further use. Preserve its data and backups. A disconnected PC cannot receive revocation until it reconnects. On the updated web POS sign in online as the opening owner, reload and open **Windows PC lost or uninstalled?** in the paused dialog. Enter the exact opening, give a reason (8–250 characters), confirm retirement and choose **Retire Windows and enable web**. Check the opening comment, verify web billing and check rejection of the retired installation on reconnect. Reconcile missing receipts against backups and ERPNext before closing. Recovery cannot retrieve sales never uploaded. Never operate both tills concurrently.

## Backups, upgrade and device loss

The current Windows user data folder is normally `%APPDATA%\POS Offline Pilot`. Preserve the entire folder including terminal.sqlite, WAL/SHM files, handover metadata, backups and operating-system key material. The diagnostic pilot.sqlite is separate. Upgrades keep a verified terminal.sqlite.v1, terminal.sqlite.v2 or terminal.sqlite.v3 matching the previous schema before migrating to schema 4. The old encrypted pages remain readable until the first successful refresh. Do not downgrade on the active data folder or restore an older backup over pending invoices. A missing or damaged database with surviving evidence blocks startup. Keep interrupted backup files for investigation.

**Verify and back up** creates a consistent terminal.sqlite.backup using SQLite, checks integrity and compares record counts. It replaces the previous local backup only after verification. Encrypted payloads depend on the original Windows user and machine. This local copy is not disaster recovery. Never run a restored copy as a second writer. Never restore an earlier queue over a newer one.

Before rollout agree a maximum loss window, encrypted off-device copy schedule, retention and named restore operators. Test recovery with the actual Windows identity and keys. Stop writes for each upgrade, reconcile and archive the latest state, verify the signed installer and backup, install without removing user data, then smoke test and resume. The installer is configured to retain user data. Test uninstall and reinstall on a clean VM first. After final reconciliation and release, follow the organization's retention and secure device removal procedure. The only unsynced copy lost with a physical disk cannot be reconstructed by ERPNext.

## Release gates

- Install locked dependencies in the repository, frontend and desktop-pilot. Use Node 24. Run web build, lint, tests and artifact verification. Run `npm run build:pilot`, `npm run windows:verify` and `npm run test:sqlite-packaged` for local validation. For distribution configure the authorized signing identity in protected CI and use `npm run windows:release`. It requires code signing and valid Authenticode status on the executable and installer. Do not distribute the unsigned pilot.
- Test clean Windows installation, upgrade from a real previous version, uninstall retention, disk exhaustion, power interruption, backup recovery, cold boot without network, printer failures and scanner latency. Set POS_PILOT_EXE to the installed executable and run `npm run test:installed-pos`. Automated tests use temporary storage and fixture sites.
- On disposable Frappe v15 and v16 benches run site migration, app tests and the authenticated multi-terminal Playwright scenario. Compare web, remote Electron and native invoice fields at ERP precision, payment ledger, taxes, printed totals, inventory and closing report. Test conflicting tills and simultaneous reconnect. Run one full non-production shift and obtain operational approval before a supervised live trial.
- Shared logic has a simulated mobile host test. Physical Android/iOS SQLite, lifecycle, touch and printer checks remain separate release gates.

See [file map and local verification](evidence/windows-cutover.md).
