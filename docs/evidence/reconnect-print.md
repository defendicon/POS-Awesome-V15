# Windows POS pilot 0.5.0

## Trial and rollout

Use a disposable ERPNext site with the matching POS Awesome backend and submission ledger installed. This build can create real submitted invoices with accounting and stock effects. Never mix training and production sales on the same terminal scope.

1. Deploy the matching backend including offline_sync/invoices.py before testing. Use an authorized terminal user with an open shift, the prepared Sales Invoice profile and a PIN-enabled cashier. Prepare and unlock as described in offline-cash-sale.md.
2. Before enabling delivery, inspect Pending on this device. Cancel unsent training sales. Enabling sync includes existing 0.4.0 sales in this site, company, warehouse, terminal user, profile, opening and cashier scope. There is no automatic migration from the browser queue.
3. Choose **Sign in and enable automatic sync** and authenticate with the same terminal user. This enables posting for this unlocked session. Lock, restart or expired authentication requires sign-in again. Offline capture remains available with a valid grant. The app does not send in the background when closed.
4. Save a test sale while disconnected. Preview Receipt and choose Print receipt to print a clearly marked local copy. Reconnect while unlocked. The app checks on reconnect, focus, after payment and periodically with bounded backoff. Do not key the same sale again after an interrupted response.
5. Check Submitted for the ERP document name. Refresh the catalog online to update quantities. Pending stock reservations remain until acknowledgement and a replacement catalog generation. Validate one accounting entry and the expected stock movement on the test site before production use.
6. Use Receipt copy for captured amounts or Print ERPNext invoice for the official online print view with profile format and letterhead. Printing is initiated by the operator. After cancellation or printer failure use the print action again. It has no submission path.
7. An uncertain request stays protected against cancellation. Check and retry queries the original request ID first. A draft, cancellation, ledger without a confirmed document or validation rejection requires review. Resolve the cause in ERPNext before retrying. Do not change cashier or close the opening with unresolved sales. This pilot does not adopt other openings or other cashiers' requests.

## Implementation map

- frontend/src/offline/sync/CoordinatorCore.ts holds the shared scheduler extracted from SyncCoordinator.ts. The web wrapper continues to persist state through the IndexedDB adapter. Native invoice delivery stores its own per-sale journal.
- frontend/src/offline/terminal/replay.ts coordinates identity checks, scoped claims, original request delivery and named submitted acknowledgements. checkout.ts provides history, receipt snapshots and stock reservation transitions. controller.mjs limits delivery to a PIN-authorized scope and authenticated site. receiptScope.ts and posapp/services/offlineReceiptPrint.ts share receipt validation.
- frontend/src/platform/CashSale.vue, TerminalPanel.vue and terminalHost.ts handle connection, review, reprint and connectivity events. The mobile host can supply its own receipt printer. No Android or iOS build was made.
- desktop-pilot/snapshots.cjs and vault.cjs implement persistent lease tokens and atomic encrypted completion in terminal.sqlite. A two-minute stale lease permits another status check. After confirmation the stored invoice no longer needs its grant. terminal.cjs, auth.cjs and transport.cjs bind restricted IPC, isolated site login, authenticated status checks, CSRF-protected JSON POST and the official print window. package.json and package-lock.json version the build.
- posawesome/posawesome/api/offline_sync/invoices.py adds a scoped status lookup. It checks profile, current opening, request ledger and document read access without granting repair rights. Existing submission and ledger uniqueness logic remain authoritative.
- frontend/tests/desktopReplay.spec.ts and platformBoundary.spec.ts check retry and reusable code boundaries. desktop-pilot/tests/sales.test.cjs and prepared.cjs exercise SQLite leases, restart, simulated server commit followed by HTTP 503, automatic reconciliation, one POST, local PDF rendering and official print routing. test_offline_sync_invoices.py covers authorization and missing versus incomplete ledger state.

## Limits

The installer is unsigned. Verification used test doubles and an unpacked Windows executable with temporary storage. No real credentials, live ERP deployment, Frappe bench migration, multi-terminal v15/v16 posting, clean-machine installation, physical printer or QZ Tray test was performed. The Windows pilot uses the system print dialog. Existing web QZ, browser printing, pricing, payment calculations, reporting and IndexedDB delivery remain on their existing paths. Local copies preserve captured amounts. Server documents remain authoritative.

Installer SHA-256 is 8D81C4B1F174EBE406928AD14EB0121B2FA7C9D45F8AF4B3DF2B80404825E580.

## Verification

- npm run build:pilot and npm run test:sqlite-packaged passed 23 host tests and two packaged executable scenarios. Printing used PDF rendering and intercepted dialog calls.
- corepack yarn --cwd frontend build, Chrome 109 CSS audit, both lint commands, asset verification, Electron smoke check and git diff --check passed.
- corepack yarn --cwd frontend test:unit --maxWorkers=3 --minWorkers=1 passed 1,482 of 1,483 tests. The 100K mock load took 15.65 seconds against 15 seconds during concurrent builds. All nine benchmark checks passed in isolation at 14.71 seconds for 100K without changing limits.
- Python standalone tests passed 37 offline sync, nine cashier, eight invoice and one submitted shift security check.
