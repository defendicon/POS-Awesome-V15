# Feature matrix

Source inspection establishes existence, not successful end-to-end verification. Track concrete
paths, checks and remaining acceptance below as implementation progresses.

| Area | Existing source | Baseline and remaining work |
|---|---|---|
| Router/shell | frontend/src/posapp/config/workspaceModules.ts; router/index.ts; components/navbar/NavbarDrawer.vue; layouts/DefaultLayout.vue; posawesome/posawesome/page/posapp/posapp.json | Grouped navigation, desktop rail and scoped preference implemented on existing routes. POS uses a temporary drawer. Workspace Home lists permission-filtered company and ERPNext document destinations without a shift for existing Page roles. Dedicated Desk entry allows purchase and stock roles without expanding the POS Page. Browser and database validation remain pending. |
| Theme | plugins/vuetify.ts; config/brandPalette.ts; styles/theme.css | Existing light/dark/automatic/RTL; preserve tokens and billing customization |
| Sales | components/pos/shell/Pos.vue; posawesome/posawesome/api/invoice.py | POS, returns/exchange, invoice management present; detailed preservation/integration verification pending |
| Payments | components/pos/shell/PayView.vue; api/payments.py | Existing receipt/allocation flows; verify scope and outgoing/employee workflows |
| Purchase | components/pos/purchase/PurchaseOrders.vue | Existing route present; full approved transaction coverage pending audit |
| Barcode | components/pos/shell/BarcodePrinting.vue; services/qzTray.ts | Existing engine/browser fallback; verify complete approved label workflows |
| Cash & Shift | components/pos/cash/CashMovementView.vue; composables/pos/shared/usePosShift.ts | Preserve shifts/accounting; independent non-cashier access pending |
| Dashboard/Reports | components/reports/Reports.vue; services/dashboardService.ts | Both dashboard/report routes currently share Reports; actionable home pending |
| Inventory/Parties | services/itemService.ts; api/item_quick_edit.py; api/customers.py | Reuse sources, complete approved operational workspaces |
| Offline | frontend/src/offline; stores/offlineSyncStore.ts | Existing coordinator/repositories/outbox; 33 site-free backend sync tests pass at source baseline |
| Native Recovery | No native implementation certified | All approved core/advanced/Center/migration requirements pending |
| Recovery reference | Separate app commitments/allocation.py; docs/PAYMENT_ALLOCATION.md | Purpose-aware guards, account locks, reversals, recurring and forecast reference; read-only MIT source, retain notice when reused |
| Compatibility | pyproject.toml; .github/workflows/ci-backend.yml | Declares >=15,<17; CI v15 Python 3.10 and v16 Python 3.14. Installed v16 is the primary source/contract target; database/runtime integration remains pending. v15 runtime verification deferred to Phase 9; no v15 installation now |

Previously recorded site-free checks include 33 offline-sync Python tests, three POS Profile
JS tests and two artifact verifier tests. The current tree also passed 17 exchange unit tests
and four printer workspace tests. The ERPNext reconciliation signature check skipped because
ERPNext was not installed in the test interpreter.

Frontend lint and build passed using Node 24.22.1 and a local dependency copy from a matching
`package.json` and `yarn.lock`. The build needed `NODE_OPTIONS=--max-old-space-size=2560`
for TypeScript on this host. The Chrome 109 CSS audit passed four Counter Grid states and
the artifact verifier validated 12 build assets. Twelve focused customer-store and item-header assertions
passed with a synthetic cache scope accepted by the customer search guard and a listener
that observes the New Item event. The full unit run started before the fixture corrections
and recorded 1,362 passes and three customer-store fixture failures. The focused rerun
covered all three failures.

The existing synthetic catalog benchmark measured approximately 1.04 s, 5.41 s and 10.57 s
to load 10,000, 50,000 and 100,000 items. These are single-run measurements and include no
browser navigation, live request or ERPNext timings. Browser and database-dependent v16 checks need safe isolated fixtures. v15 runtime verification
is deferred to final compatibility validation; its absence does not block implementation.
See docs/PENDING_VERIFICATION.md for mandatory gaps. The practical Phase 1 source/development
baseline is complete under the 2026-12-08 owner directive. The focused 12-test rerun and fixture
ESLint check passed again when reviewing this checkpoint; no full historical baseline repeated.
