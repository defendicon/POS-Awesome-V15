# POS Offline Pilot 0.3.0

## Operator steps

1. Use a test ERPNext site running the matching POS Awesome backend, including the named-profile timestamp fix. Set up a POS Profile with a warehouse, selling price list and authorized cashier. Configure a cashier PIN for offline use. Open a shift in the existing web POS first.
2. Launch the Windows pilot. Enter the HTTPS origin without a path. Choose **Sign in to ERPNext** and complete the site's normal login in its own window. Cross-site SSO is unsupported. The local Vue app never receives the ERP password or session cookie.
3. Verify the returned user, company, opening, profile, warehouse, price list and currency. The pilot uses the authenticated user's current opening. It cannot create or switch shifts. Choose **Prepare this profile** and keep the app open through completion.
4. Check the four counts against the profile scope. If the ERP terminal is locked, use a prepared cashier PIN. If no eligible PIN exists, configure it online and prepare again. Active online cashier access lasts 15 minutes after preparation. Lock the pilot before leaving it.
5. Restart offline and unlock with the authorized cashier PIN. Check a known barcode, customer mobile number, customer-specific selling rate and warehouse quantity. Search returns up to 30 matches. Prices are master records. Final discounts, taxes and invoice totals require checkout logic. Stock is a snapshot.
6. Sign in online again to prepare fresh data, or choose **Refresh data** while signed in. Refresh is a full replacement. An interrupted download leaves the previous complete generation in place. A successful preparation replaces the single active catalog, including after a profile change. Server denials can revoke access. Offline devices only learn about remote changes on reconnect. PIN expiry and profile age rules apply. Five failed PIN attempts cause a five-minute lockout.

## Change map

- In frontend/src/offline/terminal, prepare.mjs validates the opening and pages for bootstrap, items, customers, selling prices, stock, payment currencies, pricing rules and currency data. controller.mjs coordinates staging, unlock and read-only search. access.mjs and grant.mjs share age and PIN logic with the web offlineReadiness.ts and offlineCashier.ts utilities.
- In frontend/src/platform, TerminalPanel.vue and terminalHost.ts define the reusable screen and host interface. LocalPilot.vue, desktopRuntime.ts, mountLocal.ts and localEntry.ts wire it into local startup. A mobile host still needs its own isolated login, secure storage, SQLite adapter and device tests.
- In desktop-pilot, auth.cjs and transport.cjs isolate the site and restrict API requests. main.cjs, preload.cjs and terminal.cjs bind terminal actions to the local window. vault.cjs uses Windows protected storage for page contents, manifest and guard. snapshotWorker.cjs and snapshots.cjs stage pages with cursors and publish the manifest in a SQLite transaction. terminal.sqlite is separate from pilot.sqlite and browser IndexedDB. Keep the original Windows user profile. This is not a portable backup.
- In posawesome/posawesome/api/offline_sync, common.py serializes native dates and times for named profiles used by items.py and customers.py. Existing API signatures stay unchanged. Deploy this server change before testing real data.
- Package metadata and lockfile package the 0.3.0 host. CI, platformBoundary.spec.ts, terminal.test.cjs, prepared.cjs and the item and customer Python tests cover platform isolation, paging, access, interruption, restart and timestamp serialization.

## Verification and limits

- npm run build:pilot and npm run test:sqlite-packaged produced an unsigned x64 installer and passed 21 host tests plus two unpacked Windows executable tests. The latter used disposable storage and a simulated HTTPS site, including a wrong PIN and offline restart. No live ERP site, clean-machine installation or real MFA was tested.
- Installer SHA-256 is 88752FC963CD234C0D9A738D7544F401F6D23B440D1B8746BB6060C358CB1553.
- Web production build, 12 asset checks, Electron configuration smoke check and both ESLint runs passed. Frontend Vitest passed 1,471 of 1,472 during concurrent builds. The mock 50K load took 8.46 seconds against an 8-second limit. All nine catalog benchmarks passed separately with the same thresholds, including 7.45 seconds for 50K. This benchmark does not measure encrypted SQLite search at production scale.
- Standalone Python suites passed 34 offline sync tests and nine cashier tests. These use test doubles and do not replace a Frappe site test.
- The Windows catalog has no billing, submission, supervisor overrides, stock reservations, print or QZ Tray actions. Existing browser cart, UOM, pricing, payment, invoice, sync, print and reporting paths remain in use. No live accounting or stock updates were performed. Shared checkout parity, incremental updates and real-site performance remain to be verified before production use.
