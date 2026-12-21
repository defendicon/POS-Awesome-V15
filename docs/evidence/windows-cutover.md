# Windows pilot 0.6.0 verification

Release status is **unsigned test build**. Follow the [runbook](../WINDOWS_OFFLINE_RUNBOOK.md) before enrollment. No live site, physical till or user installation was changed.

## Changes

- SafeRefreshDialog.vue and terminalHandover.ts add opt-in browser preflight, checks for cooperating tabs, recovery and offline queues, device pause and server-confirmed return. terminalHandover.spec.ts covers blocked storage, interrupted requests, pending records and scope filtering.
- terminal_cutover.py and the POS Terminal Cutover DocType files store the opening assignment and preflight evidence. test_terminal_cutover.py exercises ownership, expiry, invalid reports, closing and release. The implementation uses row locking documented in the [Frappe v15 database source](https://raw.githubusercontent.com/frappe/frappe/version-15/frappe/database/database.py) and [v16 source](https://raw.githubusercontent.com/frappe/frappe/version-16/frappe/database/database.py). Site behavior still requires bench verification.
- hooks.py protects shift closing and cancellation. invoice.py checks writer identity before submission and offline_sync/invoices.py binds the trusted host credential only during submission. The server retains a digest. No accounting algorithms changed.
- offline/terminal/handover.mjs and controller.mjs implement native authorization, failure recovery, scope checks and rollback. TerminalPanel.vue, CashSale.vue and terminalHost.ts expose mode, counts, activation, backup and release. No credentials are returned by the host to these views.
- desktop-pilot/cutover.cjs, snapshots.cjs, snapshotWorker.cjs and vault.cjs check schema and integrity, migrate with backup, maintain encrypted writer state and count work across scopes. terminal.cjs and transport.cjs extend the IPC and HTTPS allowlists. tests/cutover.test.cjs and tests/prepared.cjs check old storage, resumable ownership, backup and return to web after a reconciled sale.
- Root and pilot package metadata, lockfile, scripts/electron_smoke_check.mjs, verify-windows-offline.mjs and test-installed-pos.mjs add package checks and a signed release target while preserving existing remote Electron commands.
- CI and platformBoundary.spec.ts enforce shared host boundaries. atomicSale.spec.ts and mobileHostContract.spec.ts use the same fixtures/terminalSale.ts for checkout, restart, receipt and reconnect checks.

## Local results

- npm run build:pilot produced POS Offline Pilot Setup 0.6.0.exe. Installer SHA-256 is 17F107A823BD79BC1F58443FC2250C0B6DEFB27149A9B7E7C1B35E897080856B.
- npm run windows:verify checked 66 packaged source and asset files. The signed verification correctly rejected the unsigned artifact. No Windows code-signing certificate was found in the user or machine personal store.
- npm run test:sqlite-packaged passed 27 host checks and two Windows scenarios. The installer payload was also extracted into a disposable directory. Executable and ASAR hashes matched the build. Both scenarios passed against that extracted executable. The installer itself was not run.
- Web production build including type checks, 12 web asset checks, Chrome 109 CSS audit, root and frontend lint, Electron smoke and git diff --check passed. An initial run exposed a Safe Refresh button-order regression and a 100K mock load above budget under concurrent builds. The transfer control is now hidden when work is pending. The rerun passed 1,468 non-performance tests. All 18 performance checks passed separately with unchanged limits, including 14.68 seconds for 100K against 15 seconds. The additional simulated mobile test and the shared checkout and handover fixtures passed in focused runs.
- Python standalone suites passed 59 checks with test doubles covering offline sync, cashier, invoices, shift security and terminal transfer. No live bench, authenticated Playwright session, migration, signing, real device, clean-VM installation, physical print, production-sized SQLite benchmark or off-device restore was available.
- Existing web pricing, discounts, UOM, customer selection, profile settings, cart, payments, invoice totals, QZ printing and reports remain on the same business paths. The native billing subset and limitations in the earlier evidence still apply. Preferences stay in the original application. Transfer does not copy them.

Suggested commit message is `feat(pos): guard Windows till handover, backup and signed releases`.
