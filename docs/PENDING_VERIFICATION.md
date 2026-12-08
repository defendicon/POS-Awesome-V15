# Pending verification register

This register tracks deferred evidence, not implementation completion. Apply OWNER_SCOPE.md.
Do not repeat completed baseline checks without new relevant changes. Update rows with exact
commands/environment and results when performed; final acceptance requires no mandatory gaps.
All rows below are mandatory before final release. Availability of missing infrastructure
blocks only dependent validation, not independently actionable product implementation.

| ID | Verification | Status | Required stage | Evidence / next action |
|---|---|---|---|---|
| V-01 | Full frontend unit suite after fixture corrections | PENDING | Next relevant regression run; no later than Phase 9 | Earlier run: 1,362 passed, three customer-scope fixture failures. All 12 focused tests pass after correction; full corrected suite not rerun. |
| V-02 | Browser smoke, keyboard, responsive layouts and preserved sales/counter workflows | NOT RUN | Relevant shell/operational validation; mandatory Phase 9 | Needs Playwright Chromium and an isolated synthetic site URL. Verify desktop rail offsets and reload persistence, tablet and mobile overlay behavior, focus and RTL, theme changes, and POS/Counter Grid cart and draft continuity on navigation. |
| V-03 | ERPNext/Frappe v16 database integration, permission and accounting/stock integrity | NOT RUN | Relevant financial features and Phase 9 | Installed v16 is the primary source/contract target, not a production test site. Reuse verified safe isolated v16 fixtures when needed; no production records/services. |
| V-04 | ERPNext/Frappe v15 runtime compatibility | NOT RUN | Phase 9 final compatibility | Preserve compatible APIs/Python syntax and existing CI coverage. Do not install v15 at this stage. |
| V-05 | Browser navigation/search/queue performance and before/after comparisons | NOT RUN | Phase 8 and Phase 9 | Recorded synthetic catalog baseline is available; browser/live timings are not yet measured. |

Per-feature recovery allocation/reversal/concurrency, migration dry-run/idempotency/reconciliation,
offline replay and browser/QZ printing regression evidence must also be recorded as those
features are implemented; their final acceptance requirements remain in ACCEPTANCE_CRITERIA.md.

For V-02 and V-03, also verify Workspace Home on an isolated v16 site with a user
who has no open POS shift, restricted Company User Permissions, a permitted
document type and a denied one. Use a Purchase User and a Stock User without
POS Page access. Confirm the Workspace Home Desk shortcut opens the isolated shell,
leaving and returning refreshes the scope, and the POS Page remains restricted.
Verify that each Desk link applies the selected company filter and that direct
document access follows ERPNext permissions.

For V-02, V-03 and V-05, verify Sales Invoices against synthetic Sales Invoice and
POS Invoice data across two POS Profiles and companies. Check customer and invoice
search, paging, item preview, a denied profile/document, and navigation back to
billing with a saved cart. Record browser request and rendering times on a
representative invoice history.

Verify Sales Documents item history on an isolated v16 site with submitted
invoices for the same item across profiles and companies, returns, and Frappe
User Permissions on the customer. Verify rows and summary exclude denied
documents and the POS cart's existing history still loads.

Extend the same isolated scenarios to Sales Documents modes. Test an already
billed order with remaining dispatch, customer quotation filters, and a Delivery
Note awaiting billing. Verify denial of source read, Delivery Note create and
Delivery Note submit independently, including transaction rollback on denial.

For contextual Sales Documents actions, verify configured browser, QZ PDF, and
raw receipt printing from a submitted invoice. Test fallback consent on a QZ
failure. Verify the two draft conversions open the ERPNext form without saving,
including denial for a source outside the profile company or currency.

Verify contextual invoice preparation from a quotation, order, and delivery on
an isolated v16 site. Exercise both invoice modes, disabled source settings, a
closed shift, changed cashier, and a recovered or newly changed cart. Compare
the loaded taxes and stock-update mode with the existing Invoice Management
conversion. Preparation must leave transaction and stock records unchanged.

For Payment History, use isolated v16 fixtures for customer, supplier, and
employee Payment Entries, two companies, a cancelled entry, and a mixed-currency
payment. Verify party/company denial, original currency display, paging and
receipt printing for submitted entries. Verify the payment form retains its
amounts and reconciliation selection when history is opened and closed.

For party statements and journal history, use an isolated v16 site with repeated
party rows on one journal, unrelated party rows, and a journal from another
company. Verify distinct pages, General Ledger party and company filters, report
permission denial, and native document cancellation and amendment permissions.

Verify the Dashboard on an isolated v16 site as a profile supervisor and as a
manager with company scope enabled and disabled. Compare amounts and counts with
their filtered ERPNext lists, including consolidated POS invoices, denied
Warehouse and Item records, and both receipt and outgoing Payment Entry
directions. Verify the offline review button opens the existing device queue.

Phase 3 Purchase Management integration is PENDING. On an isolated v16 site
with two companies, assigned and unassigned profiles, and restricted purchasing
roles, verify draft and submitted order access, related receipt and invoice
links, and payable visibility with full and restricted invoice and Payment
Entry access. Verify partial receipt, billing, and advance scenarios against
their native document balances. Browser verification requires an isolated site
with seeded purchasing fixtures and the built workspace assets.

Phase 3 barcode audit integration is PENDING. With isolated v16 fixtures for
two operators, profiles and companies, verify browser and QZ print outputs
generate individually named audit rows. Exercise correct and incorrect scans,
history and aggregate isolation, and the behavior of legacy rows without
profile or company. Physical QZ/raw label output requires a test printer or
authorized printer emulator and synthetic item and receipt labels.

Phase 3 Cash Movement scope verification is PENDING in the browser. Use an
isolated v16 site with multiple shifts and delayed history responses to verify
that shift changes clear prior cash data. Verify existing expense, deposit,
reversal and device sync behavior with synthetic accounting records.

Phase 3 shift history is PENDING on isolated v16. Seed submitted opening
shifts across two users, profiles and companies, including open, closed and
cancelled shifts and one foreign-currency sale. Verify opening and closing
permissions independently, history access with no active shift, stable
paging, company-currency totals and matching native Desk documents.

Phase 3 receipt label import is PENDING in isolated v16. Seed two companies
and receipts with accepted and rejected quantities, returns, an alternate
UOM, a batch, and a missing matching barcode. Verify permission denial,
receipt preview, correct label counts, source retention through serialization
and audit, and browser and QZ output with synthetic labels.

Phase 3 purchase item rate hints are PENDING on an isolated v16 site. Verify
two companies and two suppliers on a shared buying price list, restricted
Purchase Invoice and Supplier access, and profile switching during a
delayed request. Confirm the existing item row retains its UOM and currency
behavior and that supplier-restricted Item Prices cannot appear for another
supplier.

Phase 3 supplier comparison browser and DB integration is PENDING. On an
isolated v16 site, seed multiple suppliers, currencies and UOMs for one
item, a cancelled or returned invoice, and an invoice restricted by company
or user permission. Verify latest visible rates, native invoice links,
profile changes, and preservation of the unsaved purchase draft.

Phase 3 company aging drill-down is PENDING on isolated v16. Use two
companies, profile-only and company-wide supervisors, and independently
granted native Accounts Receivable and Accounts Payable report permissions.
Verify the selected month-end and company arrive in Desk, amounts match
ERPNext, and export follows native permissions.

Phase 3 purchase return preparation is PENDING on isolated v16. Use a
submitted receipt, a submitted invoice, partial returns, a fully returned
document, and cross-company or restricted documents. Verify the authorized
actions open unsaved native drafts, preserve remaining quantities, and leave
stock and accounting unchanged until the operator submits through Desk.

Phase 3 company Payment Entry reporting is PENDING on isolated v16. Seed
receipts and outgoing payments in two companies and across the selected
period boundary, including disabled or cancelled documents and foreign
currencies. Verify company-currency totals, profile-only suppression,
document permission filtering, and identical records in the linked native
lists.

Phase 3 pending purchase quantities are PENDING on isolated v16. Seed
partially received orders in different UOMs, two warehouses and companies,
restricted documents and supplier-delivered lines. Verify the stock-unit
total, warehouse switch, and lack of draft or inventory changes.

Phase 3 cash and shift reports are PENDING on isolated v16. Seed two
companies with multiple profiles and submitted and cancelled cash movements
and shifts across a month boundary. Verify role and profile restrictions,
including independent opening and closing read permissions. Compare values
and counts to the filtered native lists and check company-currency display.

Phase 3 purchase write authorization is PENDING on isolated v16. Verify an
assigned purchaser, a user without the profile, disabled feature flags,
and denied existing draft and invoice permissions. Use synthetic drafts
and follow-up transactions to confirm current ERPNext receipt, invoice,
advance and payment posting behavior for authorized operators.

Phase 3 purchase management paging is PENDING on isolated v16. Seed more
than one page of submitted orders, with recently completed orders before
older pending receipts or bills. Verify navigation, mixed-currency summary,
and delayed responses during tab and profile changes.

Phase 3 purchase payment reference verification is PENDING on isolated
v16. Compare unbilled, partially paid, and fully settled orders. Verify
that a settled invoice cannot trigger an order advance and that payable
amounts and Payment Entry references match the underlying ERPNext records.

## Resource protection deferral — 2026-12-08

| Check | Status | Required environment |
|---|---|---|
| Full frontend build, project TypeScript/lint and full regression after unfinished Phase 3 changes | DEFERRED | Isolated external CI; VPS worker has 750 MiB aggregate ceiling and 384 MiB Node heap. Historical unterminated build logs are not passes. Run focused checks sequentially here only through the resource guard. |

Isolated v16 Purchase and Payments supplier-picker checks remain PENDING.
Verify restricted and unrestricted Supplier read access in both entry
points and confirm Purchase item lookup returns only readable Items and
their UOM details.

On isolated v16, compare Dashboard sales with the linked native list as a
supervisor subject to invoice-level permissions. Verify returns,
consolidated POS invoices, and Unavailable when both sources are denied.

For the isolated Dashboard low-stock check, place more than ten
unreadable items ahead of readable items by on-hand quantity. Verify the
preview still shows the first ten readable results in the profile warehouse.

On isolated v16, verify supplier invoice analytics for company-wide and
profile-only operators, including a user with restricted Purchase Invoice
records. Compare monthly totals, supplier rankings and daily trends with
the readable submitted invoices.

Detailed Reports invoice permission parity is PENDING on isolated v16.
Compare invoice-derived sales, profit, tender, staff and item figures with
readable invoice records for restricted and unrestricted report operators.
Check both invoice sources, consolidated POS invoices and query timing.

Detailed Stock Movement is PENDING on isolated v16. Compare aggregate and
recent rows with readable ledger entries across allowed and restricted
warehouses and items, and check classification when Stock Entry is restricted.

On isolated v16, verify Inventory Status and reorder suggestions with one
readable and one restricted warehouse, plus restricted Item and Bin rows.
Compare on-hand quantities and suggested quantities with the visible balances.

On isolated v16, reconcile Reports shift snapshots and branch stock totals
with native readable documents for users with different shift, warehouse,
Item, and Bin permissions.

Extend the isolated v16 low-stock check to both Dashboard and detailed
Reports. Verify that restricted Bin rows and warehouses cannot contribute
to either list, including when restricted rows sort ahead of readable rows.

On isolated v16, verify a reorder suggestion with a restricted preferred
supplier and a readable Item Supplier alternative. Verify quantities remain
visible when all supplier records are restricted.

In isolated v16 Reports, verify that a manager with company scope and a
restricted POS Profile cannot select that profile or include it in
profile-scoped aggregates.

Run `posawesome.posawesome.api.test_items_numeric_code` on an isolated v16
Frappe test site with ERPNext and POS Awesome installed. The guarded
site-free run could not import Frappe and the test class creates Item fixtures.
Verify the Payment History permission message with an isolated user who can
read Journal Entries but cannot read Payment Entries.

On isolated v16, verify that mixed-currency invoices linked to a Purchase
Order show an unavailable payable total and that cross-currency settlement
uses native Payment Entry.

On isolated v16, exercise purchase payments with same-currency split
tenders and a split tender containing a foreign-currency bank account.
Verify that the latter is rejected before any Payment Entry is created.

On isolated v16, verify settlement after changing the supplier's default
payable account. The invoice payment should use the invoice's original
account. Verify combined settlement is rejected for two payable accounts.

On isolated v16, verify tender capping in Purchase submission and Purchase
Management. Include an order with an existing advance and a submitted order
with a fully settled linked invoice.

On isolated v16, verify both purchase entry points reject a tender that
is enabled for the company but absent from the active POS Profile. Exercise
competing purchase settlements for the same order to confirm final ledger
allocation and advance balances under contention.

For the isolated v16 purchase concurrency check, submit competing
workspace settlements against one unbilled order and against one billed
order. Verify that the second request sees the committed advance or invoice
balance and that rollback releases the order lock.

On isolated v16, change an order status to On Hold while the payment action
waits on its lock. Confirm settlement stops before selecting payment references.

On isolated v16, exercise competing workspace receipt and invoice actions
against one order. Verify no duplicate received or billed quantity and
confirm a status change to On Hold prevents the waiting follow-up.

On isolated v16, verify held orders are visible in Purchase Management All
with follow-up actions disabled and are excluded from actionable pages.

### Native recovery storage and permission checks

PENDING on an isolated synthetic v16 site with ERPNext and POS Awesome
installed and the separate recovery app absent. Verify DocType and role
fixture synchronization, disabled defaults, account uniqueness under
concurrent enrollment, and transactional rollback of a promised follow-up
if its linked event or account update fails. Use officers and managers with
distinct Company and Customer User Permissions and verify that generic
resource calls and recovery endpoints enforce the intended boundaries.
Repeat runtime compatibility on isolated v15 in Phase 9.

PENDING on the same isolated v16 site. Verify recurrence locks and cursor
rollback with concurrent generation and retries. Verify Payment Entry
allocation capacity across concurrent requests, cancellation and
amendment, reversal audit, rollback on an invalid split, and separation of
daily and special obligations. Compare the Payment Ledger before and
after allocation and manual reversal. Verify ordinary receipt cancellation
with and without native allocations, including when recovery is disabled
and the actor has accounting permissions only. Repeat on v15 in Phase 9.

PENDING on isolated v16 for discovery pagination with filtered-out
customers, native Customer/Sales Invoice/Payment Entry User Permissions,
company-currency eligibility, cross-currency outstanding comparison,
single-reference matching and ambiguous receipt review. Verify totals
against visible submitted Sales Invoice outstanding as ERPNext applies
payments and credits. Verify invoice and receipt identifiers are omitted
or denied for staff with restricted read permissions.

PENDING on isolated v16 for durable match reviews. Verify repeated
ambiguous attempts create one open case per issue, restricted users
cannot read or resolve another account's case, and manager resolution
records the actor and reason. Verify acknowledging a revision reversal
preserves the original transition history and changes no accounting data.

PENDING on isolated v16 for enrolled account queue pagination across sparse
pages, Customer User Permissions, mixed due and upcoming obligations, and
group exclusions on discovery and enrollment. Verify query plans for
synthetic large accounts and compare visible results by officer and manager.

PENDING on isolated v16 for combined queue status and due-date filters.
Compare queue classifications with individual commitment statuses when
a customer has mixed completed, partial, broken and revised promises.

### Recovery Center initial UI

PENDING browser validation in an isolated v16 environment with the
built operational workspace entry and a Recovery Officer without
billing-page access. Verify enabled-company visibility, queue paging and
rapid account switching, payment and invoice permissions, responsive
layout, and online-only Save & Next after a confirmed follow-up.

PENDING isolated v16 browser validation of Recovery Center payment draft
defaults, invoice and ledger route filters, receipt pagination, and
receipt matching with a lost response followed by an identical retry.
Verify the native draft flow respects ERPNext document permissions and
existing payment controls.

PENDING isolated Recovery Center browser verification of recurrence
forms, continuation across generation batches, stopping, revision
reasons, and combined queue filters. Verify stale responses after a
customer switch cannot update the displayed customer.

PENDING isolated browser verification of reminder previews with synthetic
contacts and receipts. Check Urdu layout, clipboard behavior, correctly
encoded WhatsApp launch URLs, scope changes and omission of the WhatsApp
action when the customer has no international-format number. Do not send.

PENDING isolated checks for Recovery Center page totals across multiple
currencies and successive pages, officer filtering with restricted
Company and User access, and reversal refresh after receipt matching.
Verify out-of-scope customers and denied accounting documents do not
contribute to the totals.

PENDING isolated v16 browser verification of configured receipt matching
and review resolution, field-level Customer contact and credit access,
and Save & Next with sparse continuation pages and real queue membership
changes after a follow-up.

PENDING isolated browser verification of manager customer discovery and
enrollment, including sparse eligibility pages, scoped Company access
and configured enrollment and follow-up defaults. Use synthetic customers.

PENDING isolated v16 assignment checks for concurrent reassignment,
company activation changes, assignment history rollback, and removal
of the former officer's account access. Verify document User Permissions
are checked for the receiving officer and that the queue refreshes.

PENDING isolated v16 target verification with multiple receipt batches,
restricted Customer and Payment Entry access, stale officer assignments,
and cancellation, amendment and reversal. Compare matched achievements
against active allocations for company, officer and customer targets.

PENDING isolated v16 forecast checks for concurrent installment generation
and reads, permission changes, month-end recurrence, cancelled or revised
commitments, currency grouping, and disabled company settings.

PENDING isolated v16 verification of forecast snapshot persistence and
deduplication, permissions after reassignment, behavioral estimates with
insufficient history, and live versus saved forecast display.

PENDING isolated v16 validation of company Recovery Report pagination,
restricted officer and customer scope, multi-currency reconciliation
and page forecast totals against the equivalent underlying account data.

PENDING isolated v16 scheduler checks for opt-in activation, due-date
cursor selection, bounded processing, configuration changes during a run,
overlap with manual generation and retry after a failed schedule. Verify
the job creates only native recovery commitments.

PENDING isolated scheduler and browser checks for in-app reminders,
including repeated runs, assignment changes, due-date changes, lead
time configuration and clearing after a saved follow-up.

PENDING isolated v16 Inventory workspace verification of warehouse and
Item User Permissions, Bin visibility, Stock Ledger route filters and
native Item and Stock Entry draft permissions. Use synthetic stock only.

PENDING isolated v16 Inventory detail checks for Item field permissions,
expired and restricted batches, warehouse and company serial scope, and
native sales and purchase report filters. Verify reorder comparisons and
Stock Reconciliation draft behavior with synthetic stock.

PENDING isolated v16 Parties checks for Customer and Supplier User
Permissions, field-level contact/address access, invoice balances
by company and currency, and native links for creation, statements,
aging, payment history and Recovery Center.

PENDING isolated v16 Purchases browser verification of document and
Supplier permissions, return links, pending predicates, native create
permissions and supplier-prefiltered history. Verify sparse Inventory
pages when filtering by nonpositive projected stock.

PENDING isolated browser and database validation of Workspace Search for
mixed-role visibility, document matching, keyboard focus, and responsiveness.
Capture baseline and changed request counts and timing with synthetic
catalog and transaction data. The search response includes server elapsed
milliseconds for that measurement.

PENDING isolated browser checks for configured search shortcuts with
active editors and Desk dialogs, and favorites and recent modules after
a role or company change on a shared terminal.

PENDING isolated browser checks for quick create and ERPNext company
defaults, filter restoration after company changes, and role changes
with a saved filter.

PENDING isolated draft-resumption checks for shared terminals and denied
documents. The focused jsdom search check measured one request for four
rapid typed prefixes and zero for opening command-only search. It did
not measure database or real-browser timing. Compare navigation and
search against the pre-Phase 8 checkpoint using repeatable synthetic
records, request counts, server elapsed time and browser timings.
