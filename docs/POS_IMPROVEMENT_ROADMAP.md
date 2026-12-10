# POS Awesome improvement roadmap

This roadmap tracks improvements to the ERPNext v16 retail and wholesale workflows. Each ID can be picked up independently once its dependencies are ready. Keep acceptance checks with the task so another contributor can reproduce the result.

## How to pick up work

- **Open** means available to claim. Add your name and issue or PR link in the owner column and change the status to **In progress**.
- **In progress** means someone is working on it. Add a short handoff note if you stop.
- **In review** means the patch is ready for review. Link the PR and attach measured results or test output.
- **Done** means the acceptance checks passed and the change landed on `develop`. Check the box and link the verifying PR or run.
- **Blocked** means a named dependency or decision prevents completion. Record that dependency and leave the box unchecked.
- Test against a disposable ERPNext v16 site. Use a separate POS Profile for each scenario when settings differ. Record the revision, runtime, terminal/browser, catalog and cart size, network conditions, sample count and result for performance work.

## Release 1 · Checkout, recovery and customer credit

| ID | Done | Status | Owner | Scope and acceptance checks |
| --- | --- | --- | --- | --- |
| POS-01 | [ ] | Open | — | **Checkout benchmark.** Exercise cold start, cached keyboard/barcode lookup, scan-to-cart, quantity edits, tender selection and online submission. Record p50/p95 separately for local lookup, server lookup, input-to-visible-cart and submit-to-confirmation. Initial targets are cached scan/add p95 under 100 ms and ordinary online submit p95 at or below 2 s. Compare using the same catalog, profile, network and terminal. |
| POS-02 | [ ] | Open | — | **Retail and wholesale presets.** Use the existing Counter Grid and Card View. Retail defaults should put scan, quantity, tender and print within keyboard reach. Wholesale should surface customer, UOM, rate, PO reference and due date. Exercise both layouts on desktop and tablet with the same profile business rules. |
| POS-03 | [ ] | Open | — | **Receipt completion.** Verify scan → cash tender → authoritative invoice → receipt. Cover split tender, tax/discount totals, and both browser and QZ paths. For a printer timeout or ambiguous delivery, keep the invoice reference and provide a safe reprint action. Confirm a print retry does not submit another invoice. |
| POS-04 | [ ] | In review | Initial PR | **Invoice Sync view.** Clarify queue state, show the original request ID and error, and distinguish loading/unreadable storage from an empty queue. Keep the existing scoped retry, reconcile, reprint and delete safeguards. Test an empty queue, a delayed/failed load, a draft and a conflicting sale, and profile switching. |
| POS-05 | [ ] | Open | — | **Live offline replay.** Exercise the actual POS and ERPNext. Submit offline, refresh or restart the browser, reconnect, and verify exactly one submitted invoice for the original request ID with the original posting time and amounts. Repeat with response loss after server commit and a competing terminal. Verify unresolved stock/credit conflicts remain visible and that retry never double-posts stock or payments. Depends on POS-04 for cashier-facing verification. |
| POS-06 | [ ] | In review | Initial PR | **Profile-scoped customer search and live balance.** Allow authorized online search while the current profile's local cache initializes. Avoid reading/writing another profile's cache and discard stale responses after switching profile. Showing balance must depend on its own profile setting. Refresh the balance on demand and keep unavailable and zero distinct. |
| POS-07 | [ ] | Open | — | **Credit sale and collection release check.** Submit a credit sale with due date on a credit-enabled profile, verify its ERPNext receivable and outstanding amount, receive a partial payment and verify Payment Entry allocation and reduced outstanding. Repeat for full payment, over-limit credit, permissions, and a company mismatch. Finish with a live cashier run on v16. Depends on POS-06. |

## Release 2 · Wholesale and collections

| ID | Done | Status | Owner | Scope and acceptance checks |
| --- | --- | --- | --- | --- |
| POS-08 | [ ] | Open | — | **Customer credit summary.** Show authorized outstanding, overdue, available credit and last payment with company/currency context. Reuse ERPNext for balances and credit-limit enforcement. Distinguish unknown, zero and stale values. Verify multiple companies, currency mismatch, access restrictions and offline behavior. |
| POS-09 | [ ] | Open | — | **Last sold rate for the selected customer.** Extend authorized item sales history with a customer-specific reference, including invoice date, sold UOM and currency. Keep the current rate governed by price lists and existing override permissions. Verify returns, canceled invoices, alternate UOM, currency and company isolation. |
| POS-10 | [ ] | Open | — | **Collections worklist.** Add promise-to-pay amount/date, follow-up ownership and outcomes alongside the existing Receive and allocation workflow. Support partial payment and reopening an unmet promise. Keep promise records separate from ledger postings. Verify receipt, allocation and outstanding against ERPNext after each action. Depends on POS-07 and POS-08. |
| POS-11 | [ ] | Open | — | **Customer ledger.** Add a permission-scoped route from the customer summary to invoices, credits, receipts and aging. Reconcile totals to ERPNext by company and currency. Link to official records and test that unrelated customer data is excluded. Depends on POS-08. |

## Release 3 · Purchasing, reporting and store operations

| ID | Done | Status | Owner | Scope and acceptance checks |
| --- | --- | --- | --- | --- |
| POS-12 | [ ] | Open | — | **Partial purchasing and receiving.** Surface ordered, received and remaining quantities, supplier price history and linked documents. Verify split receipts, unit conversions, cancellations, receiving permission and that invoice/payment records are created only when requested. |
| POS-13 | [ ] | Open | — | **Reorder visibility.** Combine warehouse stock and open purchase quantities to suggest what to reorder. Show why each item appears and let a buyer review proposed purchase lines. Test multi-warehouse/company isolation and avoid duplicate replenishment suggestions for already-open POs. Depends on POS-12. |
| POS-14 | [ ] | Open | — | **Owner dashboard actions.** Surface stuck sales, overdue receivables, cash differences and low stock, and link each result to the appropriate record or worklist. Add salesman-wise performance where the underlying invoice data supports it. Verify branch/company and supervisor margin visibility against report source totals. Depends on POS-05, POS-10 and POS-13. |
| POS-15 | [ ] | Open | — | **WhatsApp invoice sharing.** Share the official receipt after a cashier confirms the recipient and content. Keep the number editable with consent, use test recipients in validation, and check pending offline invoice, retry and mobile/desktop behavior. Depends on POS-03. |
| POS-16 | [ ] | Open | — | **Terminal setup and shortcuts.** Provide guided profile verification for barcode scanner, printer, cash drawer, catalog, opening shift and offline readiness. Make shortcut customization discoverable and prevent key conflicts. Reuse existing profile brand, configuration and permissions. Depends on POS-02 and POS-03. |

## Regression checklist

Use the same POS Profile when comparing before and after. For any affected workflow, check company, warehouse, stock, customer price list, UOM, taxes, discounts, payment method, submitted invoice, receipt, offline cache and reports together. Use the existing [feature contracts](FEATURE_CONTRACTS.md) and [verification guide](TESTING_AND_VERIFICATION.md).

- Confirm existing browser, cashier and supervisor permissions for any new display or action.
- For offline tests, retain original invoice request identity and verify server submission before reporting success.
- Record a command or artifact that demonstrates each completed check. Keep unit results, local smoke results and real transaction results distinct.
- Keep actual merchant/customer data and device credentials out of PRs, logs and screenshots.

## Progress evidence

| ID | Evidence | Remaining before Done |
| --- | --- | --- |
| POS-04 | Invoice Sync uses cashier-facing status labels and shows request identity. The dialog distinguishes storage loading and read failures from an empty queue. | Review and run the live fault/reconnect matrix in POS-05. |
| POS-06 | Profile-scoped customer search, stale-response rejection and a refresh control for live balance. The balance is available when its POS Profile option is enabled, even without permission to edit the posting date. | Review and run the full credit and collections flow in POS-07. |
