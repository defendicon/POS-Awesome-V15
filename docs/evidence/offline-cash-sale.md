# Windows offline cash sale pilot 0.4.0

## Trial procedure

Use disposable data. This release records pending Sales Invoices on one Windows device. It never submits them or posts accounting entries. Do not accept real payments with the pilot.

1. Deploy the matching backend to a test site. Configure a Sales Invoice POS Profile with a cash account in the company currency, a selling price list, a warehouse, an enabled cashier with offline PIN access and an open shift.
2. Sign in and prepare again. Older catalog snapshots lack checkout metadata. Lock the terminal, disconnect the network, and unlock with the cashier PIN.
3. Select a synced customer or check the profile default. Search by code or barcode and choose Add. Apply each quantity, UOM or permitted percentage discount change before editing the next row. Verify the line rate, per-unit discount, tax and total against a web POS fixture.
4. Restart before paying. Use the same Windows user, site, company, warehouse, terminal login, opening, profile and cashier to resume the saved cart. Only applied edits are durable. Enter the exact cash amount and choose Save pending invoice once.
5. Check the pending request ID and restart offline again. Verify the saved sale appears once and its cart is gone. If acknowledgement is interrupted, reload and check pending work before entering another sale. Cancel only a disposable unsent sale and verify reserved stock is released.
6. Keep the Windows user profile and terminal.sqlite intact. The pending view is scoped to the original opening and cashier. Resolve test data before changing scope. Refresh replaces catalog pages while preserving carts and pending rows. Stock tab shows the server snapshot. Cart availability accounts for this installation's pending reservations across cashiers.

## File map

- frontend/src/offline/terminal/checkout.ts implements host-neutral quote, cart edits, payment validation and invoice capture. It reuses pricingEngine, stock policy, invoice timestamp and request identity helpers. controller.mjs retains the verified PIN grant in the trusted host and checks scope, age and expiry. prepare.mjs requests checkout data.
- frontend/src/offline/itemPriceSelection.ts and repositories/ItemPriceRepository.ts share price selection with IndexedDB. stockQuantity.ts and stock.ts share stock-UOM conversion. invoiceTimestamp.ts accepts an explicit site timezone while keeping the web default.
- frontend/src/platform/CashSale.vue, TerminalPanel.vue and terminalHost.ts provide cart, payment and pending controls through the host interface. A future mobile host must implement secure storage, authentication and transactional register operations.
- desktop-pilot/terminal.cjs exposes the checkout action. vault.cjs protects drafts and operation payloads with Windows secure storage. snapshots.cjs adds carts, sales and a revision counter to terminal.sqlite. The transaction checks catalog generation and revision under a write lock. The encrypted operation contains the invoice, receipt without credentials, pending journal and stock reservations. Cart removal and operation persistence commit together. The unique request ID and revision prevent duplicate inserts. Only unsent operations in the same scope can be deleted.
- frontend/vite.local.config.js bundles shared code for the trusted host. desktop-pilot/package.json, package-lock.json and .gitignore cover packaging and generated output. CI includes the native transaction test.
- posawesome/posawesome/api/offline_sync/bootstrap.py and items.py provide opt-in tax template, precision, site timezone, UOM and item tax metadata. The corresponding test_offline_sync_bootstrap.py and test_offline_sync_items.py exercise the additions.
- frontend/tests/atomicSale.spec.ts checks pricing, taxes, restrictions, PIN, stock, receipt and payment. desktop-pilot/tests/sales.test.cjs injects failures after each transactional write and retries after reopening. tests/prepared.cjs exercises four packaged app launches including offline recovery and cancellation.

## Coverage limits

Supports positive whole quantities, one line per item, the customer's configured price list or profile default, simple line pricing rules, optional manual percentage discount and On Net Total taxes using profile inclusion. Missing required prices block the sale. Use web POS for advanced promotions, batch or serial selection, special taxes, below-cost policies, POS Invoice mode, credit, split tenders, foreign currencies, returns and closing. Large catalogs and queues need performance testing because checkout scans encrypted pages and pending records. Offline stock cannot include changes on other disconnected devices.

The native register has no delivery worker, web outbox integration or receipt printing yet. Existing IndexedDB queues, invoice submission, browser and QZ printing, dashboards and reports are unchanged. Server reconciliation, real ERP rounding and pricing parity, device migration, live account permissions and clean Windows installation remain unverified. The installer is unsigned.

Installer SHA-256 is B363D1A833553E3C5DE59E9459A29D8F6C94B0587CDAD6ADC9AFA8B8720688CB.

## Verification

- npm run build:pilot and npm run test:sqlite-packaged passed 22 host tests and two unpacked executable scenarios with a simulated site.
- corepack yarn --cwd frontend build, both lint runs, Chrome 109 CSS audit, verify_build_artifacts.mjs, electron_smoke_check.mjs and git diff --check passed.
- corepack yarn --cwd frontend test:unit --maxWorkers=3 --minWorkers=1 passed 1,474 of 1,475 checks. The mock 100K catalog load took 15.67 seconds against 15 seconds. All nine benchmark checks passed on a separate run with unchanged limits at 14.69 seconds for 100K. The expanded atomicSale.spec.ts passed all five cases separately.
- Standalone Python offline_sync and offline_cashier suites passed 45 checks against test doubles. No live bench, migration or deployment was performed.
