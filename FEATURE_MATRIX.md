# Feature matrix

Source inspection establishes existence, not successful end-to-end verification. Track concrete
paths, checks and remaining acceptance below as implementation progresses.

| Area | Existing source | Baseline and remaining work |
|---|---|---|
| Router/shell | frontend/src/posapp/router/index.ts; layouts/DefaultLayout.vue; components/Navbar.vue | Lazy routes and shared runtime exist; unified modules/sidebar and independent role bootstrap pending |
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
| Compatibility | pyproject.toml; .github/workflows/ci-backend.yml | Declares >=15,<17; CI v15 Python 3.10 and v16 Python 3.14. Neither runtime locally verified yet |

38 site-free baseline checks passed: 33 offline-sync Python, 3 POS Profile JS and 2 artifact verifier tests.
Full frontend build/type/lint/unit/browser and isolated ERPNext tests remain to run. No production tests authorized.
