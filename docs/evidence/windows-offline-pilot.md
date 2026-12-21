# Windows SQLite pilot • milestone 1

This is a non-selling build. On a normal first launch it shows Terminal setup, SQLite connection status and the local launch count. Close it and reopen it offline. The count must advance. The item and payment preview is exercised by a test-only fixture in a temporary profile. The installer contains no customer, cashier, site, sample item or credentials.

## Build and run

Use Windows x64 with Node 24, Corepack and npm. Run from the repository root. The pilot has a separate package, lockfile, application ID, output and user data. Keep the legacy Electron installation and browser profile intact.

```powershell
corepack yarn install --frozen-lockfile --ignore-scripts
corepack yarn --cwd frontend install --frozen-lockfile
npm --prefix desktop-pilot ci
npm run test:local-boot
npm run build:pilot
npm run test:sqlite-packaged
```

The NSIS artifact is `desktop-pilot/out/POS Offline Pilot Setup 0.1.0.exe`. The automated test launches `desktop-pilot/out/win-unpacked/POS Offline Pilot.exe` twice by default. To exercise the installed application on a disposable VM, set `POS_PILOT_EXE` to its absolute executable path and run `npm run test:installed-pos`. Confirm that a normal launch in a clean, disconnected account also advances the counter across a Windows restart. Test with no Node or development server installed. Keep the signed deployment gate closed until this passes.

## Implementation boundaries

| Files | Purpose |
|---|---|
| Root and frontend package scripts, eslint.config.mjs | Add opt-in commands and scope host lint. Existing web build, Electron main and NSIS target stay independent |
| frontend/local.html, vite.local.config.js, src/localEntry.ts | Local manifest and lazy loading. No Desk loader, network boot, socket, service worker, Dexie or operational cache in this entry |
| frontend/src/platform/ | Portable typed startup contract, preview validator, host adapter and Vue view. Test fake host requires no Node or Electron globals. Future mobile supplies its own host |
| frontend/src/posapp/mountPos.ts, posapp.ts, components/pos/payments/PaymentSummary.vue | Share Vue creation and existing item/payment presentation. Use English labels when Frappe is absent. Preserve Desk plugins, payment events and calculation logic |
| desktop-pilot/package.json and package-lock.json | Pin Electron 45.8.2 with Node's built-in SQLite. This avoids replacing legacy Electron 33 or distributing a separate native addon |
| desktop-pilot/main.cjs, preload.cjs, boundary.cjs | Single-instance local origin and sandbox. Only the main frame may request startup without arguments. No generic IPC, SQL, paths, credentials or network access |
| desktop-pilot/worker.cjs, storage.cjs, schema/001.sql | Native SQLite launch record, checked schema, rollback and staged verified backup. No business tables or connection to ERP |
| desktop-pilot/tests/, frontend/tests/{localBoot,platformBoundary,posParity}.spec.ts and fixtures/posParity.ts | Offline executable, database, host isolation and synthetic ERP payload/receipt comparisons |
| docs/evidence/pos-runtime-inventory.md | Static audit of web dependencies for subsequent migration |

The pilot uses a dedicated package instead of adding privileged capabilities to the existing remote shell. Only presentation and startup interfaces are shared today. The desktop host owns the SQLite path under its own Electron userData directory. No production enrollment, offline grants, storage migration, sales, payments, print jobs, queue processing, stock reservations, server writes or reporting changes are enabled.

## Recovery and remaining qualification

### Local verification on 2026-12-19

Windows x64, Node 24.13.0, base revision `ceb1e615`. Frozen installs in the isolated checkout resolved missing qz-tray and ESLint dependencies in the initial environment.

- Root and frontend lint passed. Frontend production build including vue-tsc and Chrome 109 CSS audit passed. Existing Electron smoke and 12 web build asset checks passed.
- Frontend run with four workers passed 1,460 of 1,461 tests. The synthetic 100,000-item benchmark took 15.32 seconds against a 15-second limit during concurrent builds. A separate rerun passed all nine benchmark tests in that file with a 14.70-second load. The benchmark uses mocked pagination with jitter. No budget was changed.
- Windows x64 NSIS build passed. Eight host tests passed for bridge restrictions, asset validation, persistent reopen, rollback, backups, locks, migration and corrupt or missing data.
- Packaged executable smoke passed on this development machine with isolated temporary user data, outbound renderer requests blocked and DNS disabled for external hosts. First launch showed setup, second launch read the seeded item, opened the lazy payment view at 125.50 and kept submission disabled. No IndexedDB databases, Node globals, Frappe or external HTTP resources were observed in the page. The backup was copied to another file and checked for integrity and prior state.
- The installer is unsigned. SHA-256 is `4AC89E5D1022F1738883B94AEAC0A289DC6D21B6A019CE8AD7C6552C26DE0B5B`. A clean-VM installation and OS reboot remain unverified.

### Recovery limits

If startup fails, preserve pilot.sqlite, its WAL and SHM files, backup and staged backup. Close the pilot before copying the directory for investigation. Never delete or reset it as a recovery step. Test restoring a verified backup into a separate directory. The pilot database is unencrypted and intended only for synthetic diagnostic data. Node reports the SQLite API as experimental on the test runtime.

Before processing real data, qualify encryption and key recovery, signed distribution, actual disk exhaustion, forced worker termination and power loss. Capture real till timings and disposable v15/v16 site traces. Finish scoped storage ports, local authentication, resource adapters, atomic checkout, replay and reconciliation before enabling a sale. No mobile native plugin, physical printer, ERP integration or live user workflow has been certified by this prototype.
