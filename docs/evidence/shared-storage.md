# Shared IndexedDB and SQLite storage • Windows pilot 0.2.0

## What a cashier can try

Open the pilot, press **Check storage**, note the launch number and close the app. Reopen it without network access. The saved check should still show the earlier launch number. The current launch counter advances separately. A failed write or failed readback displays an error. No sale is created.

The new build upgrades a pilot 0.1.0 database to schema 2, preserving its launch counter and preview. The existing browser remains on Dexie version 18. No real browser database, account, profile, opening, cart or transaction is transferred into the pilot.

## Storage boundaries

All paths below are relative to the repository root. The shared code lives in `frontend/src/offline/storage/`.

| Files | Responsibility |
| --- | --- |
| ports.ts, wire.mjs, native.ts | Scope-bound asynchronous reads, atomic change sets, serialized command execution, input and response validation, mobile-compatible bridge |
| cache.ts | Deferred grouped writes, mutation tracking during hydration, synchronous cached values owned by the caller and explicit flush before refresh |
| web.ts | New scoped keyval entries plus compatibility adapter for existing table ownership, grouped reads, legacy keyval fallbacks, structured-clone values and worker persistence |
| catalog.ts, itemSearch.ts | Scoped point reads, bounded item and customer writes, reusable barcode derivation, filtering and ranking |
| webQueries.ts, browserRecovery.ts | Existing browser indexed lookups, queue reads, counts, tab identity, saved carts and invoice intent storage. These adapters are excluded from the local renderer |
| frontend/src/offline/db.ts, cache.ts, customers.ts, writeQueue.ts, invoiceOutbox.ts | Route hydration, persistence, queue readiness, item and customer lookup, and journal access through the corresponding ports. Preserve the original worker version, migration and delivery ownership |
| frontend/src/posapp/stores/customersStore.ts, services/safeRefresh.ts, services/verifyOfflineData.ts, utils/cartRecovery.ts, composables/pos/invoice/useCartRecovery.ts | Keep browser customer searches, cache checks, protected refresh, recovery scope and ordering intact |
| desktop-pilot/schema/002.sql, storage.cjs, values.cjs | Checked schema migration, prepared SQLite queries, composite scope/key identity, bounded reads and transactional writes |
| desktop-pilot/main.cjs, worker.cjs, preload.cjs, package.json, package-lock.json | Bind to local diagnostic scope, validate sender and allowlist, execute off the UI thread, package schema and validator, bump version |
| frontend/src/localEntry.ts, platform/desktopRuntime.ts, platform/mountLocal.ts, platform/LocalPilot.vue | Select native storage before Vue mount, hydrate saved check, commit then read back before declaring success |
| frontend/vite.local.config.js, .github/workflows/ci-frontend.yml | Reject browser persistence modules in local chunks. Keep existing Node 20 web checks and exercise native parity on Node 24 |
| frontend/tests/storageContract.spec.ts, platformBoundary.spec.ts, desktop-pilot/tests/host.test.cjs, installed.cjs | Shared fixtures, import restrictions, old schema migration, rollback, backup, unauthorized request and packaged offline restart |

### Reuse

Create a store once per authorized scope. Keep scope and database selection in the host. The renderer supplies operations only. A future mobile adapter implements the same driver and must execute a complete change set in one native transaction. Never switch stores when the network changes.

```ts
const storage = createStorage(nativeDriver(host.storage))
await storage.commit({ put: [{ key: "pilot.check", value: state.launches }] })
const [saved] = await storage.read(["pilot.check"])
```

The portable driver accepts up to 500 unique keys and a serialized command or read result of up to 1,048,576 JavaScript string units. Use bounded pages. Dates travel as strings and exact decimal strings remain strings. Missing rows are absent. Null, zero, false and empty strings retain their meaning. Unsupported values such as undefined, non-finite numbers and Date objects are rejected. Await commit for durability. Flush waits for queued work. The cache reports failed background writes until a newer write for that key succeeds.

The browser continues using its existing catalog generations, customer indexes, queue transactions, local/session mirrors and migration safeguards. Native point reads and item search helpers were tested with synthetic scoped records. The packaged renderer has permission only for its diagnostic key. It cannot issue SQL or access operational queues. No new pricing, discounts, UOM, POS Profile defaults, stock, payment, invoice, QZ, print or reporting policy was introduced.

## Verification commands

Local results on Windows x64 with Node 24.13.0 on 2026-12-19:

- 269 frontend suites passed, 1,472 tests total including 11 storage contract tests. The synthetic 100,000-item benchmark completed in 14.70 seconds.
- Ten host tests and one packaged executable restart test passed. The app verified the saved diagnostic on launch two, rejected an unauthorized outbox request and opened the disabled payment preview. Separate host tests covered schema 1 migration, previous backup, invalid checksum and full rollback on a rejected row.
- Root and frontend lint, vue-tsc, web and local builds, Chrome 109 CSS audit, twelve web assets and existing Electron configuration passed in the isolated checkout. Files were compared by hash after copying to the shared workspace. The host and portable storage suites passed there too.
- The additional CI job was configured locally. No GitHub workflow or live ERP session was triggered.

Follow the dependency setup in [the pilot guide](windows-offline-pilot.md). Use Node 24 for dual-provider tests. Node 20 runs web and portable tests only.

```powershell
corepack yarn --cwd frontend test:unit tests/storageContract.spec.ts tests/platformBoundary.spec.ts
corepack yarn --cwd frontend test:unit --maxWorkers=3 --minWorkers=1
corepack yarn lint
corepack yarn --cwd frontend lint
corepack yarn --cwd frontend build
node scripts/verify_build_artifacts.mjs
node scripts/electron_smoke_check.mjs
npm run build:pilot
npm run test:sqlite-packaged
```

The NSIS artifact is `desktop-pilot/out/POS Offline Pilot Setup 0.2.0.exe`. SHA-256 is `251AAC4D0CEACD8590C6E38CC57BB456FC8805A1224D487206C57FDF0D3C45F6`. It is unsigned. The packaged executable test uses an isolated temporary directory on this development machine. Clean VM installation, mobile devices, physical printers, live ERP sites, encrypted operational storage and real disconnected checkout remain unverified.

## Next gate

Provision authenticated terminal context and migrate master-data sync adapters in milestone 6. The host must derive the scope from authorized site, user, profile, company, warehouse and applicable price and filter settings, then isolate each snapshot generation. Keep invoice, stock reservation, receipt and cart consumption in a dedicated atomic sale operation in milestone 7. Never use a series of value writes to submit a sale.
