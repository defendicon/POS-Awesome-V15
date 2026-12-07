# Unified workspace initial baseline

Approved source: `f2f005433fe66d5e81236d5b6d00bea8c29957eb`.
Development branch: `unified-business-workspace`. Phase 1 remains in progress.
See [owner scope](../OWNER_SCOPE.md), [roadmap](../MASTER_ROADMAP.md),
[feature matrix](../FEATURE_MATRIX.md), [acceptance](../ACCEPTANCE_CRITERIA.md),
[design system](../UI_DESIGN_SYSTEM.md) and [development rules](../DEVELOPMENT_RULES.md).

## Verified source structure

Vue Router lazy-loads POS, purchase orders, payments, gift cards, dashboard/reports,
barcode, cash movements and closing. Dashboard and reports currently use the same
Reports component. DefaultLayout owns shared Navbar, closing UI, bootstrap/profile,
offline storage/coordinator and network lifecycle; a sidebar alone cannot create
independent recovery-only access without tracing this bootstrap. Pinia stores separate
invoice, item, customer, pricing, offline/sync, UI and update state. Existing theme
infrastructure supports light/dark/automatic and RTL; reuse brandPalette tokens.

Backend API services include invoices, payments, quotations, customers, item processing,
idempotency, quick edit and offline master sync. Existing billing/accounting/stock,
POS Profile, cashier authentication, printing/QZ, cache/sync and reports are preservation
contracts. The source branch also contains offline cashier/recovery, restart persistence,
continuous layout customization and discount-policy work beyond the installed baseline.
Do not replace those changes with older installed files.

## Recovery reference

The separate application's purpose-aware allocation service validates payment instruction
scope, confirmed amount, recovery account, purpose, invoice and commitment/agreement target.
Its documented architecture includes recurring generation, lifecycle, review, account locks,
allocation/reversal, forecasting and controlled jobs. These are reuse candidates, not proof
that all behavior is correct or compatible. Source declares Python >=3.14; native services
must respect POS Awesome's Python >=3.10/v15 contract. The reference license is MIT with
unresolved placeholder copyright text; retain the original notice when copying and record
provenance. Inspect tests and dependencies before any port. Do not copy unrelated credit
management or create runtime imports to the separate app.

## Checks actually run

- `python3 -m unittest discover -s posawesome/posawesome/api -p 'test_offline_sync_*.py'`: 33 passed.
- `node --test scripts/pos_profile_form.test.mjs`: 3 passed.
- `node scripts/verify_build_artifacts.test.mjs`: 2 passed.

These site-free checks establish a limited source baseline. Full frontend dependencies,
build/type/lint/unit/browser, performance and ERPNext integration are not yet verified.
pyproject.toml declares Frappe/ERPNext >=15,<17. Existing backend CI defines v15/Python 3.10/
Node 20 and v16/Python 3.14/Node 24. Declaration/CI configuration does not establish a local pass.
No production build, migration, transaction or service change was performed.

## Continuation limitation

The initial host refuses the required restricted background sandbox. Private operational
records contain diagnostics and restart procedures. No unrestricted fallback is authorized.
Complete isolated runtime/dependency verification before certifying Phase 1 or beginning
product implementation. No new workspace functionality is represented as complete.
