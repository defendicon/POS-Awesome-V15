# Feature matrix

Source inspection establishes existence, not successful end-to-end verification. Track concrete
paths, checks and remaining acceptance below as implementation progresses.

| Area | Existing source | Baseline and remaining work |
|---|---|---|
| Router/shell | frontend/src/posapp/config/workspaceModules.ts; router/index.ts; components/navbar/NavbarDrawer.vue; layouts/DefaultLayout.vue; posawesome/posawesome/page/posapp/posapp.json | Grouped navigation, desktop rail and scoped preference implemented on existing routes. POS uses a temporary drawer. Workspace Home lists permission-filtered company and ERPNext document destinations without a shift for existing Page roles. Dedicated Desk entry allows purchase and stock roles without expanding the POS Page. Browser and database validation remain pending. |
| Theme | plugins/vuetify.ts; config/brandPalette.ts; styles/theme.css | Existing light/dark/automatic/RTL; preserve tokens and billing customization |
| Sales | components/pos/shell/Pos.vue; components/workspace/SalesWorkspace.vue; api/commercial_flow.py; services/salesReceiptPrint.ts | POS, returns/exchange and invoice management present. Sales Documents adds profile-scoped invoice, order, quotation, pending dispatch and delivery-to-bill search with pagination and item previews. Contextual printing shares the existing receipt path, and item previews open scoped sales history. Eligible quotes and orders can open unsaved ERPNext drafts. Invoice preparation hands off to the existing POS loader with profile, shift and cart safeguards. Isolated integration verification remains open. |
| Payments | components/pos/shell/PayView.vue; components/pos_pay/PayHistoryDialog.vue; api/payment_processing/data.py | Existing receipt and allocation flows. PayView adds party-scoped Payment Entry and Journal Entry history, receipt reprints, ERPNext document links, and a filtered General Ledger shortcut. Isolated payment verification remains open. |
| Purchase | components/pos/purchase/PurchaseOrders.vue | Authorized Purchase Order history, linked receipts and invoices, payable visibility, native return preparation and invoice-backed supplier comparison implemented; remaining approved purchase and inventory extensions are assigned to Phase 7 |
| Barcode | components/pos/shell/BarcodePrinting.vue; services/qzTray.ts | Existing engine and browser fallback; profile-scoped audit, scan verification and Purchase Receipt import implemented. Isolated printer verification pending |
| Cash & Shift | components/pos/cash/CashMovementView.vue; composables/pos/shared/usePosShift.ts | Existing expense, deposit and reconciliation flows plus permission-filtered opening and closing history without an active shift. Isolated role and accounting checks pending. |
| Dashboard/Reports | components/workspace/WorkspaceDashboard.vue; components/reports/Reports.vue; services/dashboardService.ts | Dashboard shows today's profile sales, drafts, permitted company payment and order metrics, low stock, and device sync review. Reports applies scoped source permissions to detailed analytics and links to authorized native company aging reports and filtered Payment Entry, cash movement, and shift lists. Native recovery metrics and isolated verification remain open. |
| Inventory/Parties | services/itemService.ts; api/item_quick_edit.py; api/customers.py | Reuse sources, complete approved operational workspaces |
| Offline | frontend/src/offline; stores/offlineSyncStore.ts | Existing coordinator/repositories/outbox; 33 site-free backend sync tests pass at source baseline |
| Native Recovery | Native settings, enrollment, follow-ups, promises, recurrence, explicit receipt allocations and reversals implemented in source | Eligibility discovery, matching review, Recovery Center, and advanced workflows are present in source. Phase 9 adds optional legacy migration with dry run, replay, and reconciliation. Isolated runtime and release acceptance remain pending. |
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
