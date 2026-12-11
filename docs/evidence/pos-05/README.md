# POS-05 offline invoice replay

Status is **In progress** in [draft PR #3168](https://github.com/defendicon/POS-Awesome-V15/pull/3168).

## Committed response lost

The disposable Frappe 16.65.0 and ERPNext 16.63.0 Bench used the synthetic Counter Grid fixture and a USD 11 cash sale. Playwright let the live submit request complete on ERPNext and then dropped its response before Chromium received it. It held automatic outbox traffic while checking that the browser had a durable invoice intent for the original request ID.

Two concurrent outbox requests for that identity both acknowledged the same submitted Sales Invoice. ERPNext retained one submitted invoice for the request ID. Posting date, posting time, grand total and paid amount matched the original committed invoice. The test canceled the fixture invoice.

To reproduce, use the disposable Counter Grid fixture and authentication settings in the [POS-01 evidence](../pos-01/README.md). Set `POSA_COUNTER_GRID_REPLAY_E2E=1` as an additional opt-in and run from `frontend`:

```sh
yarn playwright test tests/e2e/counter-grid-performance.spec.ts --grep 'outbox replays' --workers=1
```

## Offline sale across a Chromium restart

On the same live v16 fixture, the cashier submitted a cash sale while Chromium was offline. The POS confirmed the offline save and stored the invoice intent in IndexedDB. The test closed Chromium and reopened the same browser profile. Before releasing the outbox request on reconnect, it checked that the original request ID and posting timestamp were still queued.

ERPNext submitted exactly one Sales Invoice for that request ID. The invoice posting date, posting time, grand total and paid amount matched the queued sale. The POS removed the acknowledged write from its queue. The test canceled the fixture invoice.

Use the disposable Counter Grid fixture and authentication settings in the [POS-01 evidence](../pos-01/README.md), including an online cashier user with a PIN. Set `POSA_COUNTER_GRID_RESTART_E2E=1` as an additional opt-in and run from `frontend`:

```sh
yarn playwright test tests/e2e/counter-grid-performance.spec.ts --grep 'survives a Chromium' --workers=1
```

An independently authenticated competing terminal, stock and credit conflict visibility, and separate stock and payment ledger counts remain open.
