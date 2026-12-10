# POS-01 checkout benchmark

Status is **In review**. Owner is @defendicon. Review is in [draft PR #3170](https://github.com/defendicon/POS-Awesome-V15/pull/3170). The benchmark change targets `stage-develop` at `f2310ea3`. The roadmap is currently in [draft PR #3168](https://github.com/defendicon/POS-Awesome-V15/pull/3168). This evidence file can merge independently and be linked from the roadmap when it lands.

## Reproduction

Use a disposable ERPNext v16 site and an authorized Counter Grid terminal. Assign a synthetic customer, a stocked item with a real test barcode and price, and a cash tender to the test POS Profile. Use separate profiles when changing settings between scenarios. For server search, enable limited search and use distinct queries that miss the local catalog. For cached barcode, warm the catalog with the target barcode before collecting samples.

From `frontend`, set `POSA_COUNTER_GRID_PERF_E2E=1`, set the existing `POSA_SMOKE_BASE_URL` and authentication variables, then run:

```sh
yarn playwright test tests/e2e/counter-grid-performance.spec.ts --workers=1
```

| Variable | Fixture input |
| --- | --- |
| `POSA_COUNTER_GRID_POS_PROFILE` | Test profile name |
| `POSA_COUNTER_GRID_PERF_ITEM` | Stocked test item code |
| `POSA_COUNTER_GRID_PERF_BARCODE` | Barcode for the same item |
| `POSA_COUNTER_GRID_PERF_SERVER_QUERIES` | Pipe-separated search terms, one per sample including two warm-ups |
| `POSA_COUNTER_GRID_PERF_CASH_METHOD` | Cash tender label, if explicitly selecting it |
| `POSA_COUNTER_GRID_PERF_RUNS` | Measured sample count per scenario |

The server-search test correlates the visible result with the HTTP request for that query. The barcode test uses the Counter Grid lookup and keyboard selection path. It records time from Enter to the visible lookup result and to the visible cart row, including browser automation overhead, and checks for catalog lookup requests during that interval. Cash submission records UI confirmation and later ERPNext ledger confirmation separately. The cash test cancels its verified submitted invoices after each sample.

## Verification

The fixture used Frappe 16.65.0 and ERPNext 16.63.0, Chromium 156 headless at 1280 × 720, local HTTP on loopback, one synthetic USD item at USD 10, 100 units in the profile warehouse, and a one-item cart. Two warm-ups and six measured runs were requested per scenario. The diagnostic run reused one disposable profile and toggled fast-counter caching between the server and barcode attempts. Use separate profiles for the full acceptance matrix.

- **Live cashier, server search pending.** The dialog displayed the synthetic item, but Playwright did not observe a matching live lookup response within 10 seconds. No new server p95 is claimed. The roadmap retains the earlier 895 ms p95 result.
- **Live cashier, cached barcode and quantity pending.** Barcode lookup selected the synthetic item and quantity changed to 2 with the row total changing to USD 20. The terminal-lock dialog then intercepted Remove item and reported no enabled cashiers for the profile. The sample loop could not complete, so the cached p95 gate remains pending.
- **Live cashier, cash submission pending.** The terminal-lock scrim intercepted Pay before the first measured submission. No cashier submit-to-confirmation p95 is claimed. Cold-start timing also remains pending because the diagnostic starts included terminal setup or reloads.
- **Backend integration passed.** Scoped search returned the fixture at USD 10 and the ERPNext Bin confirmed 100 units in the profile warehouse. A separate ERPNext Sales Invoice integration submitted USD 10 cash at zero outstanding, verified a USD 10 cash ledger debit and one stock unit issued, then rolled back the transaction.
- **Unit tests passed.** 22 focused frontend checks for cash movement, offline cash, loader paths and cache key parity, and 21 backend checks for ERPNext compatibility, POS access and write guards.
- **Build passed.** Type check, production build, Chrome 109 CSS audit, asset manifest verification and the v16 site migration completed.

## Roadmap dependencies

- **POS-03** remains open for complete receipt coverage. The earlier evidence reports three cash invoices followed by a warning toast intercepting Pay.
- **POS-05** remains pending POS-04 and real offline fault/replay coverage.
- **POS-07** remains pending POS-06 and the full live cashier credit and allocation matrix. The earlier backend partial-payment evidence still applies to that task.
- **POS-06B and POS-09** are already represented on `stage-develop` by commit `00340a8b`, merged in [PR #3169](https://github.com/defendicon/POS-Awesome-V15/pull/3169). Their remaining tracker acceptance checks still need their own evidence.
