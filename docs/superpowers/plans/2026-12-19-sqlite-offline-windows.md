# SQLite and Independent Windows POS Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After authorized online preparation, a cashier can restart Windows with no network, unlock the correct shift, sell, print, recover after a crash and reconnect without losing or duplicating a transaction.

**Architecture:** Keep one Vue/Pinia POS and one set of business rules. Browser runs inside Frappe with Dexie. Windows packages the UI locally and uses a narrow native bridge to a SQLite worker. A future mobile host can implement the same operations with a different SQLite driver and device services.

**Tech Stack:** Vue 3, TypeScript, Vite, Electron, electron-builder NSIS, SQLite, existing Python/Frappe APIs, Vitest, Playwright and Node tests.

---

## Chunk 1: Deliver a reversible Windows pilot and preserve web behavior

### Scope and decisions

Baseline inspected at `ceb1e615` on 2026-12-19. Read AGENTS.md and all four mandatory docs again on the implementation branch. Use `docs/CART_RESTART_RECOVERY.md`, `docs/SAFE_REFRESH_AND_OFFLINE_REPRINT.md`, `docs/PRINTING_SYSTEM.md` and `docs/electron/packaging-audit.md` as regression references. This document describes proposed work. All gates start unverified.

- **First release** covers one Windows x64 till per installation, one active sales window, multiple authorized cashiers within existing rules. Use a local disk and a persistent installation identity. No shared SQLite file, independent ERP ledger, new offline permissions or automatic Windows service. Sync runs while the app is open and resumes at launch.
- **Independence** covers local startup, prepared offline workflows, local receipts and recovery. First setup, new credentials, opening a new shift, server-authorized approvals, official submission and accounting still require ERP access. Keep existing online flows available inside the installed client. Inventory every current offline action before enabling it.
- **Preservation** means browser remains deployable independently, old desktop remains usable before cutover and the pilot cannot replace a feature until parity tests pass. Use separate build target and explicit per-installation enrollment. Never switch database automatically on a connection change.
- **Mobile** reuses the renderer, business services, DTOs, sync policy, migration definitions and tests. A future Capacitor host supplies SQLite, secrets, lifecycle, transport, print and scanner integrations. No APK, iOS project, Flutter rewrite, LAN stock service, new printer driver or mobile background delivery promise in this release.

### File ownership map

Paths below are relative to repo root. In tasks, F = `frontend/src/`, T = `frontend/tests/`, E = `electron/`, B = `posawesome/posawesome/api/`. Files marked new are proposals.

| Existing source of truth | Change boundary |
|---|---|
| `frontend/vite.config.js`, F`loader.ts`, F`bootstrap/bootController.ts`, F`posapp/posapp.ts` | Keep Desk entry. Extract reusable mount and compose a local entry before importing modules with side effects |
| E`main.js`, E`preload.js`, E`renderer/setup.html`, E`renderer/offline.html`, `package.json` | Retain remote shell. Isolate local application, setup and server authentication windows |
| F`offline/db.ts`, F`posapp/workers/itemWorker.js`, F`offline/cache.ts`, F`offline/index.ts` | Dexie v18 plus worker and memory hydration stay behind web adapter. Native uses SQLite for operational persistence |
| F`offline/sync/SyncCoordinator.ts`, F`offline/sync/syncState.ts`, F`offline/sync/adapters/`, B`offline_sync/` | Keep scheduling, resource scope, pagination and existing API payloads |
| F`offline/invoices.ts`, F`offline/writeQueue.ts`, F`offline/invoiceOutbox.ts`, F`offline/invoiceRecovery.ts`, F`offline/stock.ts` | Preserve queue semantics, introduce atomic native commands and a single delivery owner |
| F`posapp/services/invoiceService.ts`, F`posapp/composables/pos/payments/usePaymentSubmission.ts`, F`posapp/composables/pos/payments/usePosPaySubmission.ts` | Keep existing pricing, validation, builders, online submission and error presentation |

### Delivery protocol

Each numbered task is a separate reviewable change. Split the resource and workflow rows into individual commits. For each checkbox group, first add the named test, run it against the prior revision and record the expected missing behavior. Characterization tests should already pass. Implement the smallest change, repeat the same command, run the linked suites and commit only named files when green. Record command, revision, platform, fixture size and outcome in new `docs/evidence/windows-offline-pilot.md`. Never use live customer or payment data.

From repo root use `yarn --cwd frontend test:unit tests/<name>.spec.ts` for T files, `node --test electron/tests/<name>.test.cjs` for pure host tests. Run native driver tests under packaged Electron with the dedicated harness in task 4. Run integration tests against disposable v15 and v16 sites. Preserve baseline failures separately, investigate every new failure.

### 1. Freeze behavior before introducing a second runtime

- [ ] Create T`posParity.spec.ts` and T`fixtures/posParity.ts`. Run the current builder and receipt normalization against fixed synthetic sale times and two profiles with different warehouses, customer filters, currency, taxes, rounding, payment and print settings. Save expected line, total, stock, payload and receipt fields from reviewed current results.
- [ ] Inventory direct storage and Frappe consumers with the commands below. Classify each hit by read, mutation, startup side effect, browser-only integration or server requirement. Include dynamic method names and network traces from online workflows. Save the matrix in new `docs/evidence/pos-runtime-inventory.md`.
- [ ] Capture existing web and remote-shell behavior for all rows in the release matrix. Mark missing fixtures and unsupported operations explicitly. Record cold boot, barcode lookup, search and checkout timings on the target till with a representative catalog.
- [ ] Run the baseline commands at the end of this plan before changing runtime code. Gate the pilot on a named owner and test for each operational write.

```powershell
git grep -n -E 'Dexie|indexedDB|\bdb\.|localStorage|sessionStorage|new Worker' -- frontend/src ':!frontend/src/libs'
git grep -n -E 'frappe\.|window\.frappe|fetch\(|/assets/|/api/|socket.io|serviceWorker' -- frontend/src ':!frontend/src/libs'
git grep -n -E 'saveOfflineInvoice|enqueueWriteQueueEntry|posa_client_request_id|syncOfflineInvoices' -- frontend/src posawesome/posawesome/api
```

### 2. Prove local boot before migrating real transactions

- [ ] Wire E`main.js` to launch the local protocol only for a development build with a test flag. Supply an isolated read-only fixture runtime for this milestone. Keep fixtures out of release builds. Acquire the single-instance lock before opening a sales window.

- [ ] Create T`localBoot.spec.ts` and E`tests/localBoot.e2e.cjs`. Deny external network, clear browser caches and assert first launch shows setup. With synthetic prepared data require a real Vue item screen, working lazy-loaded payment view and disabled sale action. Expect current remote shell to show offline fallback.
- [ ] Add `frontend/local.html`, `frontend/vite.local.config.js`, F`localEntry.ts` and F`posapp/mountPos.ts`. Extract shared mounting from F`posapp/posapp.ts`. Supply router, Pinia, Vuetify, translations, site timezone, locale, currency precision and errors through explicit startup inputs. Keep the Desk wrapper and F`loader.ts` registration intact.
- [ ] Create F`platform/runtime.ts` and F`platform/webRuntime.ts`. Install the selected runtime **before** dynamic import of POS modules. Move eager Dexie construction, global exposure, worker initialization and post-hydration registration to the web path. Avoid fake successful Frappe calls. Trace missing global helpers through the inventory.
- [ ] Build local assets into `dist-local/` with a separate manifest, relative paths, included socket dependency where needed, fonts, translations, CSS, icons, receipt templates, worker scripts and scanner assets. Keep the web asset base, output and service worker untouched. Resolve F`posapp/utils/workerUrl.ts` per host. Disable web bundle replacement and Desk redirects on local boot.
- [ ] Add E`localProtocol.js` to serve only packaged manifest assets at a stable secure standard origin `posa://app/`. Reject traversal, unexpected hosts and arbitrary file access. Keep the current server URL shell as a separate mode. Test with no DNS and missing chunks. Show repair UI without clearing storage.
- [ ] Add root scripts `build:local` and `test:local-boot`. Run `yarn build:local` then `yarn test:local-boot`. Require zero remote asset dependencies, no Desk session and no operational IndexedDB opens. Rebuild web and verify its manifest separately.

### 3. Define the host contract and protect the local boundary

- [ ] Add T`platformBoundary.spec.ts` and E`tests/bridge.test.cjs`. Reject a remote frame, iframe, unexpected navigation, wrong site, forged scope, oversized payload, unknown operation and malformed response. Ensure no remote renderer has a database or secret API.
- [ ] Create F`platform/contracts.ts`, F`platform/desktopRuntime.ts`, E`localPreload.js` and E`ipc.js`. Keep nodeIntegration off, contextIsolation and sandbox on for local content. Check sender window, main frame, origin and operation schema on every call. Restrict popups, external protocols, CSP and permissions, including explicit QZ loopback needs. Restrict existing setup IPC to its intended sender.
- [ ] Define versioned JSON requests with bounded arrays and field lengths. Validate both directions at runtime. Main resolves scope from the unlocked session, rejects stale handles and owns the database path. Never expose SQL, file paths, generic IPC, arbitrary HTTP requests, cookies or keys to Vue.
- [ ] Keep interfaces asynchronous and operation-based. Include host lifecycle, secure credentials, connectivity, print, scanner and storage capabilities. Use transaction-sized commands so mobile plugins need no cross-bridge callback transaction. Example envelope for the first parity test:

```ts
type SaleRef = { requestId: string; scopeHandle: string }
type CommitSale = SaleRef & {
  v: 1
  op: "commitSale"
  preparedSaleJson: string
  receiptJson: string
  cartRevision: number
}
type CommitResult =
  | { state: "pending" | "existing"; requestId: string }
  | { state: "blocked"; reason: "scope" | "conflict" | "storage" | "stock" | "policy" }
interface SaleStore {
  commitSale(input: CommitSale): Promise<CommitResult>
  lookupSale(ref: SaleRef): Promise<"pending" | "submitted" | "review" | "missing">
}
```

- [ ] Bind the request ID to the existing prepared invoice and validate against the trusted context. Derive reservations from the shared signed stock-UOM transformation. Keep money at existing precision throughout serialization. Reject mismatched receipt totals. On IPC timeout query the same ID before retrying.
- [ ] Run bridge and boundary tests. Add an import check rejecting Electron, Node, native driver and Capacitor imports in shared POS logic. Mount the same fixture under web, desktop and a fake mobile host with no Node globals.

### 4. Qualify SQLite on an installed Windows build

- [ ] In root `package.json` add a separate pilot electron-builder configuration in E`builder.pilot.cjs` and a `build:pilot` script. Include local assets, shared SQL, host files and unpacked native binaries. Keep the production target unchanged. Add a test-only launch harness in `scripts/test-installed-pos.mjs` and root `test:installed-pos` command. Run `yarn build:pilot`, install on a disposable VM, run `yarn test:installed-pos localBoot` and check the installed shell launches offline. Test fixtures enter through the isolated test harness only.

- [ ] Create E`tests/sqliteHarness.cjs`, E`storage/worker.js`, E`storage/open.js`, E`storage/migrate.js`, E`storage/backup.js` and new `shared/sqlite/001-core.sql`. Add `test:sqlite-packaged` to root scripts. First prove open, insert, process exit and reopen in a packaged x64 build under a standard Windows account.
- [ ] Evaluate a maintained Electron-compatible SQLite binding such as better-sqlite3 in a dedicated worker. Check Electron support lifecycle, native ABI, Windows rebuild, license, encryption requirements and ASAR unpacking before pinning one driver in root `package.json` and `yarn.lock`. Isolate any Electron upgrade and rerun remote-shell tests first. Do not ship native modules to the web bundle.
- [ ] Store each installation/site database on a local disk beneath Electron userData, isolated by canonical server origin and site identity. Restrict OS access, protect credentials and encryption keys via OS-backed storage, retain existing encrypted grants and exclude secrets from logs, backups and receipts. Document data-at-rest and restore policy before real data. If full database encryption is required, qualify a compatible encrypted driver and key recovery first. Ordinary SQLite alone provides no encryption.
- [ ] Use one writer, bounded busy timeout, foreign keys on each connection, WAL on local disk and FULL synchronization. Check actual settings at open. Run ordered checksum-verified migrations inside transactions, record schema version atomically, refuse newer schemas and show recovery on corruption. Keep migrations portable across target SQLite versions.
- [ ] Test disk full, locked file, interrupted migration, failed restore, unexpected power loss simulation and worker death. Create a consistent SQLite backup before upgrades, verify integrity and restore into a separate path. Never copy only the active WAL database file. Never reset to empty on an open error.
- [ ] Run `yarn test:sqlite-packaged` against the installed binary. Require actual create/read/restart, backup and rollback evidence. A file-existence smoke check cannot qualify this step.

**Proposed logical schema.** Use versioned JSON for ERP documents and typed indexed columns for filtering and claims. Separate master scope (site, terminal user, company, profile, warehouse and relevant pricing/filter context) from sale scope (also opening, cashier and terminal). Use immutable IDs and explicit scope joins. Keep tab/window ownership on carts.

| Tables | Keys and invariants |
|---|---|
| scopes, bootstrap, grants | unique authorized scope, snapshot version, prepared time, expiry, encrypted grant and PIN version |
| sync_state, catalog_generation | scope + resource, successful watermark, page cursor, completeness, active generation and last error |
| items, item_keys, customers, customer_keys | scope + generation + stable record ID, exact barcode/UOM, serial, batch, normalized token and mobile indexes |
| item_prices, pricing_rules, rule_targets, exchange_rates | preserve source IDs, price list, customer, UOM, currency, dates and rule targets. Never collapse multiple valid prices into one item row |
| stock_snapshot, reservations | scoped warehouse/item/lot keys and signed stock quantities per request and line, one effective reservation per line |
| carts, submission_journal, receipts | ownership, revision and scope, durable sale link, receipt snapshot and eventual ERP name |
| operations, dependencies, attempts | one delivery identity per site/entity/request, immutable payload, status, attempt count, next retry, lease token/expiry, result and audit trail |
| settings, handovers, auxiliary_cache | preserve source scope, currencies, independent non-invoice work and resource-specific TTL |

Starting DDL for the delivery identity, with one site per database. Add dependent tables in the same migration before enabling sales.

```sql
CREATE TABLE operations (
  entity TEXT NOT NULL,
  request_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN
    ('pending','syncing','retrying','review','dead_letter','acknowledged')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER,
  server_name TEXT,
  PRIMARY KEY(entity, request_id)
);
CREATE INDEX due_operations ON operations(scope_id, state, next_at);
```

### 5. Replace direct persistence calls without changing browser semantics

- [ ] Create T`storageContract.spec.ts`, F`offline/storage/ports.ts`, F`offline/storage/web.ts`, F`offline/storage/native.ts` and E`storage/catalog.js`. Test identical fixtures through Dexie and the real SQLite harness. Verify absent, null, zero, Unicode, case, dates and precision survive round trips.
- [ ] Route F`offline/db.ts` hydration, memory, persist, flush and queue readiness through the selected provider. Keep synchronous cached reads compatible after hydration. Await authoritative commits before mutating visible successful state. Preserve web schema and F`posapp/workers/itemWorker.js` version checks. Split pure search work from Dexie persistence.
- [ ] Migrate F`offline/cache.ts`, F`offline/customers.ts`, F`posapp/stores/customersStore.ts`, F`posapp/services/verifyOfflineData.ts`, F`posapp/services/safeRefresh.ts` and direct UI consumers found in task 1. Include F`posapp/components/pos/Payments.vue`, F`posapp/components/pos/shell/Pos.vue`, F`posapp/layouts/DefaultLayout.vue` and F`posapp/composables/pos/payments/usePaymentMethods.ts` where they access storage.
- [ ] Move operational local/session storage such as saved carts, journals and device identity behind explicit ports. Keep layout preferences presentation-only. Keep online exchange session ownership and expiry. Do not hydrate the whole catalog on startup.
- [ ] Run T`offlineStartupHydration.spec.ts`, T`persistenceWorkerSchemaSafety.spec.ts`, T`storageContract.spec.ts` and the inventory again. Fail local CI if operational data falls through to Dexie, browser memory alone or a silent empty fallback.

### 6. Prepare a trusted terminal and load master data

Run `yarn --cwd frontend test:unit tests/catalogParity.spec.ts` after each adapter pair below. Compare identical web/native inputs and assert exact returned record IDs, order, scope and sync progress. Use F`offline/sync/adapters/` for these files.

- [ ] Route `bootstrapConfig.ts` and `customers.ts` through storage ports. Verify custom defaults, profile filters, mobile number lookup and customer-specific price lists.
- [ ] Route `items.ts` through staged catalog writes. Verify barcode, batch, serial and alternate UOM lookup across a generation switch.
- [ ] Route `itemPrices.ts` and `pricingRules.ts` through scoped repositories. Test overlapping dates, customer group targets and removed rules.
- [ ] Route `currencyMatrix.ts` and `paymentMethodCurrencies.ts` through dated currency and payment data. Check missing rates and account currencies.
- [ ] Route `stock.ts` through warehouse snapshots. Prove refresh retains unresolved signed reservations and stale completions cannot overwrite a switched scope.

- [ ] Add T`preparedTerminal.spec.ts`, E`tests/auth.test.cjs`, E`auth.js`, E`transport.js` and F`platform/terminalState.ts`. Test initial offline setup denial, valid unlock, expired session, wrong PIN, clock rollback, revoked user, wrong opening and cross-company access.
- [ ] Use a separate isolated HTTPS Frappe login window and persistent per-site session. Keep normal authentication, MFA, CSRF and permissions. Main performs allowlisted method requests using that session. Validate redirects, response type, site, timeout and session expiry. Do not persist passwords or treat an HTML login page as success. Preserve existing callbacks, errors, uploads, print links and realtime behavior via tested adapters.
- [ ] Reuse B`offline_sync/bootstrap.py`, F`offline/bootstrapSnapshot.ts`, F`posapp/utils/offlineCashier.ts` and F`posapp/services/offlineReadiness.ts`. Preserve encrypted PIN unlock, profile and expiry checks and the five-failure lockout across restarts. Preserve server-side signature verification on replay. Never ship server signing secrets or serialize the whole Desk session. If a required field is absent, add a versioned permission-checked optional response and matching server tests.
- [ ] Confirm existing authorized opening, terminal user, profile, company, warehouse, cashier and policy before enrollment. Preserve profile-controlled 1–168 hour grant duration, default 24 hours, server revalidation and existing replay window up to 30 days. Expired offline authority blocks new sales while retaining recovery. Recheck online PIN before the next online sale. Do not grant supervisor rights offline.
- [ ] Add T`catalogParity.spec.ts`. Route F`offline/sync/syncState.ts` and resource adapters through scoped SQLite writes. Keep F`offline/repositories/ItemPriceRepository.ts`, F`offline/repositories/PricingRuleRepository.ts` and F`offline/repositories/CurrencyRateRepository.ts` as shared readers over both providers.
- [ ] Load profile defaults, filters, custom flags, customer data, item groups, item keys, UOM, stock, prices, dates, customer/group pricing targets, payment currencies, taxes, print settings and required receipt assets. Compare every adapter with B`offline_sync/`. Implement missing deltas only where evidence requires them.
- [ ] Write full snapshots to staging generations. Commit page and cursor together, publish only after all required pages validate, then advance the successful watermark. Apply tombstones and scope changes. Discard stale completions after a profile switch. Keep prior complete data subject to existing age and Warn/Block policy. Preserve reservations and pending work.
- [ ] Drive a single readiness result for startup, diagnostics and checkout. Test interruption on page two, old null scope, missing records, profile change and stale data. Kill the process after preparation, disconnect networking and verify unlock, real item lookup and totals without any network wait.

| Startup state | Permitted action |
|---|---|
| New or incomplete setup | Connect and finish authorized preparation. Never infer an opening |
| Prepared and locked | Verify cashier and scope before displaying protected data |
| Authorized offline | Use existing readiness and profile rules per action. Show age and pending counts |
| Session unavailable during replay | Pause sends, retain work, prompt for online authentication. Evaluate offline eligibility independently |
| Corrupt database, incompatible version or unverifiable authority | Block affected operations, provide restricted diagnostics and recovery. Never silently switch storage |

### 7. Commit the complete sale and recover its cart

Register the new crash suite with the task 4 runner. After each pilot rebuild and reinstall run `yarn test:installed-pos crashSale` against disposable storage.

- [ ] Add T`atomicSale.spec.ts`, E`storage/sales.js` and E`tests/crashSale.e2e.cjs`. Inject failures after every write and after commit before UI acknowledgement. Reopen from disk and assert either an untouched recoverable cart or one complete pending sale.
- [ ] Extract shared preparation from F`offline/invoices.ts` using F`offline/idempotency.ts` and F`offline/invoiceTimestamp.ts`. Preserve manual posting values, site time and original request ID. Validate the same visible cart, payment totals and immutable payload. Prevent double-click submission while pending.
- [ ] In one native write transaction verify scope, cart revision and current stock policy, compare any existing identity, persist operation, receipt snapshot, journal and signed reservations, and mark the cart consumed. Reject conflicting data under an existing ID. Commit before showing success, clearing the visible cart or printing. On storage failure retain the cart and show the cause.
- [ ] Project the native operation into F`offline/writeQueue.ts`, F`offline/invoiceOutbox.ts` and recovery views without duplicate sends. Preserve web off/dual_write/coordinator behavior. Include outbox-only, dead-letter and uncertain work in counts. Deletion before any send must release linked stock and queue views atomically. Never delete an uncertain send.
- [ ] Route F`posapp/composables/pos/invoice/useCartRecovery.ts` and F`posapp/utils/cartRecovery.ts` through scoped persistence. Require explicit adoption, empty destination, matching scope and inactive owner. Preserve original until destination is durable. Never restore credentials, supervisor approvals or a queued sale as a new cart.
- [ ] Exercise F`offline/customers.ts`, F`offline/payments.ts`, F`offline/cash_movements.ts` and F`offline/cashierHandover.ts` separately. Preserve existing eligibility, customer mapping, dependency order, per-currency handovers and independent journals. No new offline authorization for card capture, refunds, credit or closing.
- [ ] Run T`writeQueueTransactions.spec.ts`, T`invoiceOutbox.spec.ts`, T`cartRecovery.spec.ts`, T`savedCartRecovery.spec.ts` and both new tests. Assert one stock effect per sale after restart, repeated clicks, duplicate IDs, cancellation and failed persistence.

### 8. Reconnect safely and preserve printing

Register the reconnect suite with the task 4 runner. Run `yarn test:installed-pos reconnect` on each disposable site after reinstalling the pilot build.

- [ ] Create T`desktopReplay.spec.ts`, E`storage/claims.js` and E`tests/reconnect.e2e.cjs`. Simulate a server commit followed by lost response, draft response, validation failure, revoked permission, stale lease and concurrent resume/reconnect.
- [ ] Retain F`offline/sync/SyncCoordinator.ts` as scheduler. Reuse existing submission methods and B`idempotency.py`. Check authenticated ERP availability at launch, resume, manual retry and network recovery. Use bounded backoff with jitter. Serialize delivery claims in SQLite, persist attempt before send and match lease token on completion. No parallel Electron replay daemon.
- [ ] Reconcile ambiguous sends by original request ID before another delivery. Verify actual server lookup and uniqueness under concurrency on v15 and v16. If absent, implement permission-scoped lookup and duplicate prevention with backend tests before pilot. Expired leases return to reconciliation. Pause on authentication failure. Keep business rejections visible for review without infinite return retries.
- [ ] Use F`offline/invoiceAcknowledgement.ts` for a named submitted invoice only. Persist ERP link, recovery status and reservation transition together. Prevent a stock gap between acknowledgement and refreshed server quantities. Never count an ERP-posted sale twice. Preserve original posting time and rejected drafts.
- [ ] Use F`posapp/services/offlineReceiptPrint.ts`, F`offline_print_template.ts` and F`posapp/services/qzTray.ts`. Test saved local reprint with network disabled, missing QZ, uncertain print requiring consent and official reprint by ERP name. Verify real printer and local-origin QZ trust. Printing failure must never resubmit the sale.
- [ ] Run new tests plus T`offlineReceiptPrint.spec.ts`, T`offlinePrintTemplate.spec.ts` and T`e2e/multi-terminal-invoice-idempotency.spec.ts` through Playwright for the last file. Verify exactly one submitted ERP document and matching ledger effects for each accepted request.

### 9. Cut over existing tills without transferring live queues

- [ ] Add E`cutover.js`, E`tests/cutover.test.cjs` and new `docs/WINDOWS_OFFLINE_RUNBOOK.md`. Test old origin unavailable, unreadable old storage, pending work, interrupted enrollment and rollback after first sale.
- [ ] Default to a clean online enrollment. The local origin cannot assume access to remote-origin IndexedDB. In the original authenticated shell run existing Safe Refresh and recovery checks, flush writes, check all scopes, other tabs, saved carts, journals, exchanges, unsynced customers, payments, cash movements and uncertain requests. Resolve or finish each in its original runtime. Preserve old data. No raw database import.
- [ ] Require a successful final preflight while the old till is quiescent. Record server, terminal, opening, counts, last acknowledged IDs and cutover marker. Require a fresh authorized preparation and compare profile, totals, printers, hardware and user preferences. Migrate only validated non-secret preferences via a versioned allowlist. Do not enable both writers for the same till.
- [ ] Keep local mode disabled by default for upgrades. Before first local write, rollback can restore old mode after verifying no new work. After local writes, stop checkout, inventory and reconcile work, preserve the latest database, then switch only when clean. If offline or blocked, use a compatible recovery build. Never restore an older backup over newer unsynced sales.
- [ ] For updates, stage signed app and verified backup, quiesce writes, migrate, run local smoke checks and activate. Test older binaries refusing newer schemas, uninstall/reinstall retention and secure decommission after reconciliation. Any unresolved work blocks automatic reset, server change or destructive uninstall.
- [ ] Document device loss explicitly. Offline records lost with the only physical disk cannot be reconstructed from ERP. Agree an encrypted off-device backup schedule, retention, restore access and maximum acceptable loss before rollout.

### 10. Release gates and future mobile proof

- [ ] Promote the verified pilot packaging rules into the opt-in Windows target in root `package.json`, update `scripts/electron_smoke_check.mjs` and extend `scripts/test-installed-pos.mjs` to run every suite by default. Verify local assets, shared SQL and native binaries are included. Exclude fixtures, credentials and local data. Repeat installed tests on clean release installations.
- [ ] Run the following from repo root after adding the proposed scripts. Existing baseline excludes commands marked NEW. Check the resulting executable on a clean Windows VM without Node, bench or a development server.

```powershell
yarn lint
yarn --cwd frontend lint
yarn --cwd frontend type-check
yarn --cwd frontend test:unit
yarn --cwd frontend test:smoke
yarn --cwd frontend test:perf
yarn build
yarn verify:build
yarn electron:smoke
yarn build:local            # NEW
yarn test:local-boot        # NEW
yarn electron:build:win
yarn release:verify
yarn test:sqlite-packaged   # NEW
yarn test:installed-pos     # NEW
```

- [ ] Run pure host tests with `Get-ChildItem electron/tests -Filter '*.test.cjs' | ForEach-Object { node --test $_.FullName; if ($LASTEXITCODE) { throw $_.Name } }`. From each configured bench run `bench --site <test-site> run-tests --app posawesome` using its disposable site name. Record unavailable infrastructure as unverified.
- [ ] Add T`mobileHostContract.spec.ts`. Use the same sale fixture, simulated pause, terminated process, explicit resume, unavailable QZ, touch layout and reconnect through a fake mobile bridge. Verify shared TypeScript never depends on Electron or a perpetual background timer. Run real device SQLite and printer tests before any future mobile release.
- [ ] Execute the matrix below across browser, remote Electron and installed local Electron for applicable online/offline modes. Compare normalized business fields exactly at ERP precision. Retain raw fixture diffs, sanitized logs and failure screenshots.
- [ ] Pilot one non-production till through a complete shift including offline restart and interrupted reconnect. Compare pending counts, ERP names, stock, payment totals and closing report. Then pilot one supervised production till before a wider rollout. Stop expansion on unexplained differences, broken existing workflows or data loss.

| Gate | Required evidence |
|---|---|
| Catalog and cart | Search by code, name, barcode, alternate UOM, serial and batch. Test customer/item filters, edits, remove, held carts, large carts, responsive layouts and scanner |
| Pricing | Customer list before profile fallback, manual rate, rules, both discount controls, inclusive/exclusive taxes, dated FX, zero price policy and below-cost supervisor checks |
| Payment and documents | Split tender, rounding, change, credit freshness, manual posting, Sales Invoice and POS Invoice where supported. Cart, payment, ERP payload, QZ and HTML values agree |
| Boundaries | Exchange stays online and atomic, orders and quotations remain online, return rejection retains draft, shift handover is device-local, accounting close and reports use ERP authority |
| Recovery | Cold reboot after preparation, empty/missing/stale cache, crash at every transaction boundary, lost response, duplicate send, clock change, expired grant, offline reprint and Safe Refresh |
| Isolation | Two companies, warehouses, sites, openings, cashiers and simultaneous terminals. No data leakage. Remote stock conflicts remain reviewable. Disconnected terminals cannot guarantee shared stock |
| Deployment | Upgrade from old IndexedDB, old worker compatibility, native ABI, clean install, failed upgrade, verified restore, rollback, disk full, unavailable printer, no secret leakage |
| Performance | Compare cold boot, barcode p95, customer search, large cart and commit latency against task 1 on identical hardware. Establish acceptable budgets before pilot. Block unexplained regressions |

**First demonstrable milestone:** Tasks 1–4 end with a packaged, non-selling prototype that opens without ERP, renders a fixture and proves durable SQLite restart. Tasks 5–8 enable real prepared test sales. Tasks 9–10 gate deployment. Do not advertise production readiness from a successful build alone.

**Suggested commit sequence:** `test(pos): freeze web checkout behavior`, `feat(desktop): boot packaged POS offline`, `feat(storage): add scoped SQLite provider`, `feat(pos): prepare offline terminal and persist sales atomically`, `test(desktop): verify replay and reversible cutover`.

**Technical references:** [Electron security](https://www.electronjs.org/docs/latest/tutorial/security), [native module packaging](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules), [SQLite WAL](https://www.sqlite.org/wal.html), [online backup](https://sqlite.org/backup.html).
