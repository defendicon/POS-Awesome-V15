# POS-05 offline invoice replay

Status is **In progress** in [draft PR #3168](https://github.com/defendicon/POS-Awesome-V15/pull/3168).

## Committed response lost

The disposable Frappe 16.65.0 and ERPNext 16.63.0 Bench used the synthetic Counter Grid fixture and a USD 11 cash sale. Playwright let the live submit request complete on ERPNext and then dropped its response before Chromium received it. It held automatic outbox traffic while checking that the browser had a durable invoice intent for the original request ID.

Two concurrent outbox requests for that identity both acknowledged the same submitted Sales Invoice. ERPNext retained one submitted invoice for the request ID. Posting date, posting time, grand total and paid amount matched the original committed invoice. The test canceled the fixture invoice.

To reproduce, use the disposable Counter Grid fixture and authentication settings in the [POS-01 evidence](../pos-01/README.md). Set `POSA_COUNTER_GRID_REPLAY_E2E=1` as an additional opt-in and run from `frontend`:

```sh
yarn playwright test tests/e2e/counter-grid-performance.spec.ts --grep 'outbox replays' --workers=1
```

The browser was online when the initial sale was sent. Offline enqueue followed by a fresh browser session, an independently authenticated competing terminal, stock and credit conflicts, and separate stock and payment ledger counts remain open.
