# Unified workspace initial baseline

Approved source: `f2f005433fe66d5e81236d5b6d00bea8c29957eb`.
Development branch: `unified-business-workspace`. Phase 1 practical source/development baseline is complete under the 2026-12-08 owner directive.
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

Additional recorded evidence: 17 exchange tests and four printer workspace tests passed;
frontend ESLint and build passed with `NODE_OPTIONS=--max-old-space-size=2560`, including
TypeScript, Vite and four Chrome 109 Counter Grid CSS states; 12 build assets verified.
The original full frontend run recorded 1,362 passes and three customer fixture failures
before corrections. Reviewed corrections set the synthetic profile cache scope and attach
an explicit New Item listener. All 12 focused customer-store/item-header tests and their
ESLint checks pass. The full corrected frontend-suite rerun remains pending.

Existing synthetic catalog measurements: approximately 1.04/5.41/10.57 seconds for
10K/50K/100K items (single runs, not browser/live request timings). See FEATURE_MATRIX.md.
The restricted worker reached the worktree and ran source checks. The historical sandbox
startup blocker is not the current development blocker. No production test was performed.

ERPNext/Frappe v16 is installed and is the primary read-only source/contract target.
pyproject.toml and existing backend CI preserve >=15,<17 compatibility; installed runtime
presence does not establish isolated database verification. Do not install v15 now.

Remaining full-suite/browser/database/v15/performance evidence is explicitly recorded in
[PENDING_VERIFICATION.md](PENDING_VERIFICATION.md). These gaps do not block Phase 2 source
implementation. They remain mandatory before final production readiness.
