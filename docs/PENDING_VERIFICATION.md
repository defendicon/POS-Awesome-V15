# Pending verification register

This register tracks deferred evidence, not implementation completion. Apply OWNER_SCOPE.md.
Do not repeat completed baseline checks without new relevant changes. Update rows with exact
commands/environment and results when performed; final acceptance requires no mandatory gaps.
All rows below are mandatory before final release. Availability of missing infrastructure
blocks only dependent validation, not independently actionable product implementation.

| ID | Verification | Status | Required stage | Evidence / next action |
|---|---|---|---|---|
| V-01 | Full frontend unit suite after fixture corrections | PASSED at baseline 18964dce | Phase 9 | Owner-verified 1,385 frontend tests; [Frontend CI](https://github.com/defendicon/POS-Awesome-V15/actions/runs/48350712715) succeeded. No repeat requested for the unchanged frontend. |
| V-02 | Browser smoke, keyboard, responsive layouts and preserved sales/counter workflows | NOT RUN | Relevant shell/operational validation; mandatory Phase 9 | Needs Playwright Chromium and an isolated synthetic site URL. Verify desktop rail offsets and reload persistence, tablet and mobile overlay behavior, focus and RTL, theme changes, and POS/Counter Grid cart and draft continuity on navigation. |
| V-03 | ERPNext/Frappe v16 database integration, permission and accounting/stock integrity | PENDING | Relevant financial features and Phase 9 | Baseline backend checks passed in CI. Real Recovery business/accounting acceptance is now defined in runtime-acceptance.yml; execution evidence pending. Broader stock and workspace checks remain pending. No production test target. |
| V-04 | ERPNext/Frappe v15 runtime compatibility | PENDING | Phase 9 final compatibility | Baseline backend and 87 Recovery/migration regressions passed on both versions. Real business/database acceptance is scheduled in isolated GitHub Actions, v16 first, then v15. No local v15 installation. |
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

PENDING synthetic isolated v16 import validation for native schema sync,
dry-run planning, idempotent replay and transaction rollback. Use a
private synthetic export and a site with POS Awesome installed and the
legacy app absent. Full frontend CI, Chromium, isolated v16 accounting
and v15 compatibility evidence remain required for release readiness.

PENDING isolated replay and reconciliation of schedules and allocations.
Check monthly cursor continuation, duplicate occurrences, mixed active
and reversed receipt allocations, cancellation after import, and atomic
rollback when a receipt has insufficient capacity.

PENDING isolated v16 migration checks for assignment audit, historical
receipt credit, targets and normalized account snapshots. Reconcile source
and destination totals and confirm replay with the legacy app absent.

### Phase 9 evidence and isolated runtime needs

The guarded migration and recovery unittest modules passed 40 tests.
This includes mapped-row replay, changed-export rejection, and linking a
promise to its source follow-up. Database persistence is still NOT RUN.

For mandatory acceptance, use isolated Frappe/ERPNext v16 and v15 sites
with synthetic fixtures and POS Awesome installed without Payment Recovery.
The environments need their own database, cache, scheduler and workers,
plus a built frontend, Playwright Chromium and isolated test endpoints.
Run the full frontend build, lint, typecheck and suite in external CI
with the locked dependencies. Use isolated print fixtures for browser
and QZ checks. No production service or live fixture is a test target.

PENDING isolated comparison of manifest reconciliation totals with
persisted commitments and allocations by currency after apply and replay.
Verify ERPNext ledger balances are unchanged by the import.

The guarded migration and recovery modules passed 42 site-independent
tests, including persisted reconciliation against simulated records.
Run the reconciliation against actual isolated v16 persistence and
compare ERPNext ledger balances before and after migration.

The guarded migration and recovery modules passed 43 site-independent
tests after adding reference preflight. Verify dry run and apply agree
on missing currencies, historical users and duplicate occurrences on the
isolated target. The current permitted workspace contains no verified
isolated site target for the database, browser or v15 runtime checks.

The guarded migration and recovery unittest modules passed 45 tests,
including write-free history validation and preservation of native event
time and actor on apply. PENDING isolated v16 validation that follow-up
and assignment history display the imported actor in chronological order,
keep account-scoped visibility and preserve metadata on replay.

The guarded recovery and migration unittest modules passed 46 tests.
The reversal audit check rejects a date without a time in dry run and
accepts a valid site-local timestamp for a matching cancelled receipt.
Persistence and ledger comparison remain pending on isolated v16.

The guarded recovery and migration unittest modules passed 47 tests.
A simulated receipt substitution with identical totals was reported
as an allocation difference. Isolated reconciliation against real
synthetic site persistence remains pending.

The guarded recovery and migration modules passed 48 tests, including
stable receipt planning order across reversed input. PENDING isolated
v16 concurrent import/replay against overlapping synthetic receipts,
including receipt capacity, rollback and lock behavior.

The guarded recovery and migration modules passed 49 tests, covering
calendar overflow and installments beyond a legacy schedule end date.
PENDING isolated v16 split-batch schedule import, final in-window
installment replay, and confirmation that generation stops at the end date.

The guarded migration and recovery modules passed 49 tests with expanded
allocation audit and officer attribution assertions. PENDING isolated
v16 confirmation of imported allocation history and officer target
totals when the audit actor, credited officer and assignee differ.

The guarded recovery and migration modules passed 49 tests after adding
officer credit comparison to allocation reconciliation. The focused check
detects changed officer credit when financial totals match. Confirm the
report and officer target impact on the isolated v16 fixture.

The guarded recovery and migration modules passed 50 tests after
correcting a missing customer in the cancellation test fixture.
PENDING isolated v16 replay after an officer is disabled or an invoice
is cancelled, and verification that a new row still enforces eligibility.

The guarded migration and recovery modules passed 50 tests after
adding mapped-account scope validation. PENDING isolated v16 replay
with an invalid account mapping, including confirmation that no child
record is written.

The guarded recovery and migration modules passed 50 tests with
expanded mapped allocation scope coverage. Confirm rejection of a
mismatched allocation account during isolated v16 reconciliation.

The guarded migration and recovery modules passed 51 tests, including
settings import delegation to native exclusion validation. PENDING
isolated v16 validation for exclusion permissions, persistence and
queue filtering after enabling native recovery.

The guarded recovery and migration modules passed 52 tests, including
the active target date boundary and archive preservation. Confirm
active and archived target persistence and visibility in isolated v16.

The guarded recovery and migration modules passed 52 tests with
expanded snapshot normalization coverage. PENDING isolated v16
snapshot history ordering and forecast rendering after import.

The guarded recovery and migration modules passed 53 tests, including
syntax error reporting before document access or writes. Isolated
v16 migration acceptance remains pending.

The guarded recovery and migration modules passed 54 tests, including
installment count and adjusted amount preflight. PENDING isolated v16
verification that generation and forecasting stop at the imported cap.

Guarded recovery and migration unit tests passed 54 tests, and guarded
ESLint passed for RecoveryAssignment.vue. PENDING isolated schema sync,
import, replay, and browser history for an initial assignment.

The guarded recovery and migration modules passed 55 tests, including
ambiguous manifest rejection before document access. Isolated v16
acceptance remains pending.

The guarded recovery and migration modules passed 57 tests, including
company and settings lock order. PENDING isolated v16 concurrent
enable-versus-import checks with existing and initially absent settings.

The guarded recovery and migration modules passed 57 tests with
expanded assertions for current mapping reads on apply. PENDING
isolated v16 concurrent replay of a batch immediately after its first
apply, including mapping visibility, lock behavior, and absence of
duplicate inserts.

The guarded recovery and migration modules passed 58 tests, including
destination received-amount precision validation. PENDING isolated v16
comparison of persisted fulfillment and allocation totals under
different destination currency precisions.

The guarded recovery and migration modules passed 59 tests, including
canonical date preflight. Isolated v16 migration persistence remains
pending.

The guarded recovery and migration modules passed 60 tests. PENDING
isolated v16 import and browser display of historical Payment Refused
and Other outcomes, with the native recording choices preserved.

The guarded recovery and migration modules passed 61 tests, including
Superseded commitment state and audit preservation. Confirm imported
history and exclusion from open commitment forecasts in isolated v16.

The guarded recovery and migration modules passed 61 tests with
expanded state discrepancy assertions. PENDING isolated v16
reconciliation after a migrated commitment changes state or due date.

The guarded recovery and migration modules passed 61 tests with
expanded allocation invoice scope coverage. PENDING isolated v16
validation of rejected inaccessible and wrong-customer references.

The guarded recovery and migration modules passed 61 tests including
rejection of a reconciliation manifest missing active allocations.
PENDING isolated v16 console apply, explicit commit, replay, and
reconciliation using the operator guide.

The guarded recovery and migration modules passed 62 tests, including
legacy approval and expiry status mapping. Verify stopped schedule
persistence, forecast exclusion, and generator exclusion in isolated v16.

The guarded recovery and migration modules passed 63 tests covering
legacy account reminder mapping. PENDING isolated v16 confirmation
that inactive source accounts do not inherit pending reminders and
that native exclusion and queue rules apply after activation.

The guarded recovery and migration modules passed 63 tests with
expanded reminder exclusion coverage. PENDING isolated v16 verification
of candidate SQL, exclusions after migration, and paging when many due
accounts are excluded. No reminder job was run against a site.

The guarded recovery and migration modules passed 63 tests with
expanded scheduled generation exclusion coverage. PENDING isolated
v16 scheduler selection and generation for eligible and excluded
synthetic accounts following import.

The guarded recovery and migration modules passed 63 tests with
expanded stopped schedule coverage. PENDING isolated v16 split-batch
migration of active agreements for inactive source accounts, including
forecast and scheduler exclusion.

The guarded recovery and migration modules passed 64 tests, including
a simulated split batch using the original customer and account status.
PENDING isolated v16 split-batch persistence and scheduler checks.

The guarded recovery and migration modules passed 64 tests with
expanded replay receipt currency and cancellation coverage. PENDING
isolated v16 replay against a cancelled synthetic receipt.

The guarded recovery and migration modules passed 64 tests with
expanded duplicate target replay coverage. Verify mapping integrity
and replay persistence on the isolated v16 site.

The guarded recovery and migration modules passed 65 tests, including
missing nonfinancial targets during reconciliation. Confirm mapping
counts and missing-target handling on the isolated v16 fixture.

The guarded recovery and migration modules passed 65 tests, including
rollback to separate savepoints when mapping insertion fails after a
native record insertion. PENDING equivalent rollback on isolated v16,
including confirmation that the native row and audit mapping are absent.

The guarded recovery and migration modules passed 66 tests, including
propagation of a simulated transaction deadlock. PENDING isolated
v16 confirmation of rollback and idempotent retry after a database
aborts an apply.

The guarded recovery and migration modules passed 66 tests with
expanded interval validation. Isolated v16 recurrence replay remains
pending.

The guarded recovery and migration modules passed 66 tests with
legacy default holiday policy coverage. Confirm the imported
calendar and installment boundaries during isolated v16 replay.

The guarded recovery and migration modules passed 66 tests with
expanded schedule approval audit coverage. Isolated persistence of
schedule audit and stop reasons remains pending.

Guarded recovery and migration unit tests passed 66 tests. Guarded
ESLint passed for RecoverySchedules.vue. PENDING isolated schema sync,
multi-month generation, forecast parity, and browser display.

The guarded recovery and migration modules passed 66 tests with
recurring occurrence discrepancy checks. PENDING isolated
persistence and reconciliation of differing occurrence and due dates.

Guarded recovery and migration modules passed 66 tests, including
schedule-link discrepancy detection. Isolated v16 persistence and
split-batch reconciliation remain pending.

Guarded recovery and migration tests passed 66 tests, including
replay rejection of a child linked to the wrong account. PENDING
isolated v16 verification of persisted account, commitment and
schedule link checks during replay.

Guarded recovery and migration modules passed 66 tests with schedule
cursor audit coverage. Verify split-batch validation on isolated v16
after the native schedule advances.

Guarded recovery and migration tests passed 67 tests. A split-batch
planner regression checks that the stored legacy cursor remains
authoritative after native advancement and that older mappings use
the fallback. Actual persistence remains pending on isolated v16.

Guarded recovery and migration tests passed 67 tests with current-read
duplicate installment coverage. PENDING isolated v16 verification that
apply detects an installment committed after its initial transaction read.

Guarded recovery and migration tests passed 67 tests with resolved
currency reconciliation coverage. PENDING isolated v16 replay and
reconciliation after a synthetic company default currency change.

Guarded recovery and migration tests passed 67 tests with field-level
commitment diagnostics. Verify report output against persisted
synthetic commitments on isolated v16.

Guarded recovery and migration tests passed 67 tests with reversal
audit discrepancy coverage. Verify persisted reversal metadata on
isolated v16.

The guarded recovery and migration modules passed 67 tests with
commitment invoice-link comparison. Isolated v16 verification of
persisted invoice links and reconciliation remains pending.

Guarded recovery and migration tests passed 67 tests with mixed-currency
reconciliation coverage. Confirm grouped discrepant totals on isolated v16.

Guarded recovery and migration tests passed 68 tests, including
reference type validation before document access. Isolated v16
persistence and replay remain pending.

Guarded recovery and migration tests passed 69 tests with nonfinite
manifest value rejection. Isolated v16 persistence remains pending.

Guarded recovery and migration tests passed 70 tests with destination
reference validation. Isolated v16 reference and permission acceptance
remains pending.

Guarded recovery and migration tests passed 70 tests with exact
commitment account mapping coverage. PENDING isolated v16
verification of persisted split-batch account links.

Guarded recovery and migration tests passed 70 tests with nonfinancial
mapping company validation. Verify persisted mapping scope on isolated v16.

Guarded recovery and migration tests passed 71 tests with child-account
scope coverage. PENDING isolated v16 verification of persisted links.

Guarded recovery and migration tests passed 72 tests, including
collection target scope reconciliation. Verify persisted target scope
on isolated v16.

Guarded recovery and migration modules passed 72 tests with explicit
ordering by grouped allocation fields. PENDING grouped query execution
on isolated v16 and v15 with strict SQL grouping enabled.

Guarded recovery and migration tests passed 73 tests, including
mixed-company manifest rejection before document access or locking.
Isolated end-to-end company permissions remain pending.

Guarded recovery and migration tests passed 73 tests with dry-run
mapping preview assertions. PENDING isolated comparison of dry-run
mapped fields and persisted values.

Guarded recovery and migration tests passed 73 tests with missing
source follow-up detection. PENDING isolated v16 verification of
correct and changed persisted follow-up links.

Guarded recovery and migration tests passed 74 tests with reviewed
manifest fingerprint coverage. Verify the console workflow on isolated v16.

Guarded recovery and migration tests passed 74 tests with reconciliation
fingerprint validation. PENDING isolated console evidence across dry
run, apply, and reconciliation.

Guarded recovery and migration tests passed 75 tests with company-scoped
mapping lookups and a current account existence read. Verify concurrent
account creation and replay on isolated v16.

### Phase 9 receipt capacity diagnostics

Batch capacity validation in `recovery_migration.py` now identifies the
affected Payment Entry. The regression in `test_recovery_migration.py`
checks the diagnostic and confirms the batch writes nothing on failure.
The operator guide documents the result. Native allocation limits and
accounting posting are outside this diagnostic change.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 76 tests. `git diff --check` passed.
PENDING isolated v16 verification of batch capacity and rollback with
submitted synthetic receipts.

### Phase 9 reconciliation of missing targets

Recovery migration reconciliation now identifies the source row and
record type when a mapping is missing, differs from the reviewed row,
or points to a deleted target. The same lookup covers settings,
commitments, allocations, and the other manifest record types.
The focused tests cover deleted settings and allocation targets.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 76 tests. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation with synthetic orphaned mappings and actual Frappe document loading.

### Phase 9 schedule calendar reconciliation

`recovery_migration.py` reports persisted calendar differences using the
same recurrence normalization as import. `test_recovery_migration.py`
checks a changed monthly interval and a normally advanced cursor.
The comparison leaves schedule generation, payment allocations and ledger
posting outside its scope. The operator guide documents the report.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 77 tests. `git diff --check` passed. PENDING isolated v16 and v15 schedule import and reconciliation with persisted Date and Int fields and a generated installment.

### Phase 9 collection target reconciliation

`recovery_migration.py` now compares imported collection target dates,
currency, amount, and archive status after checking company and scope.
`test_recovery_migration.py` verifies a matching target and detects a
changed amount, end date, and archive state. The operator guide documents
the new report fields. The comparison is read-only.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 77 tests. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation of collection targets with persisted currency precision and archive fields.

### Phase 9 recovery settings reconciliation

Migration reconciliation compares imported balance thresholds, follow-up
intervals, and customer exclusions with persisted settings. It reports
field names and accommodates enabling native recovery after migration.
The existing settings regression now checks activation and configuration
drift. The operator guide describes the new report field.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 77 tests. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation with persisted settings precision, customer exclusions, and post-import activation.

### Phase 9 recovery account reconciliation

`recovery_migration.py` now compares account assignment, priority and
follow-up date using the import mapping. `test_recovery_migration.py`
covers a legacy on-hold account and detects later assignment and date
changes. The read-only report leaves native enrollment and accounting
operations untouched. The migration guide documents the new field.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 78 tests. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation of persisted officer, priority, and follow-up date fields.

### Phase 9 follow-up reconciliation

`recovery_migration.py` compares persisted follow-up outcomes, dates,
and remarks using the import normalization after checking account
scope. `test_recovery_migration.py` covers a matching legacy outcome and
changes to all three fields. The migration guide documents the read-only
report, which does not include remarks or alter commitment links.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 79 tests. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation of persisted follow-ups and linked promises.

### Phase 9 assignment and snapshot reconciliation

`recovery_migration.py` shares assignment and snapshot normalization
between import and reconciliation and reports changed fields after
checking account scope. The new regression covers a changed assignment
reason and malformed persisted forecast JSON. The migration guide
documents the read-only result.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 80 tests after correcting the synthetic historical user fixture. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation with persisted assignment history and snapshots.

### Phase 9 replay company validation

Dry run and apply now verify that existing mapped settings and
collection targets still belong to the manifest company. Apply reads
under the existing transaction locks. The replay regression checks
that a mismatched company fails before writes and a matching replay
adds nothing. The migration guide describes the check.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 80 tests. `git diff --check` passed. PENDING isolated v16 and v15 replay with synthetic settings and target mappings across companies.

### Phase 9 schedule ownership reconciliation

`recovery_migration.py` now compares the mapped schedule account with
the commitment account for schedules in the current or an earlier batch.
The recurring commitment regression rejects a schedule owned by another
account. The migration guide describes this read-only validation.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 80 tests. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation with recurring commitments referencing schedules imported in a prior batch.

### Phase 9 linked follow-up replay

`recovery_migration.py` rejects replay of a mapped follow-up that has a
saved promise link when the manifest omits its source promise. The
existing check still verifies the target commitment when both rows are
present. The focused replay regression verifies rejection before writes.
The migration guide documents the paired replay requirement.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 80 tests. `git diff --check` passed. PENDING isolated v16 and v15 paired replay and omitted-promise rejection.

### Phase 9 linked follow-up reconciliation

The read-only reconciliation report now rejects a linked follow-up
when the manifest omits its source promise or fails to establish its
saved link. The focused regression checks the omitted promise and
confirms the report writes nothing. The operator guide documents
the paired reconciliation requirement.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 81 tests. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation with linked synthetic promises and follow-ups.

### Phase 9 reversed allocation coverage

Reconciliation now lists unrepresented reversed native allocations for
the reviewed commitments. The existing allocation regression confirms
that omitted history can appear in the report even when active totals
match. The guide explains how to interpret later native activity.
The change is read-only.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 81 tests. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation of omitted synthetic reversed allocations.

### Phase 9 unlisted active allocations

Reconciliation now identifies unlisted active and reversed allocation
records in a single read scoped to the reviewed commitment IDs.
The focused regression covers both lists and confirms active allocations
still contribute to the persisted total. The operator guide explains
both report fields.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 81 tests. `git diff --check` passed. PENDING isolated v16 and v15 verification of allocation inventory and totals with synthetic submitted receipts.

### Phase 9 allocation account scope

Reconciliation checks the account on every persisted allocation for the
reviewed commitments before computing totals or returning allocation
details. The focused regression verifies that an unlisted row with a
different account stops reconciliation before the aggregate read.
The migration guide describes the validation.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 81 tests. `git diff --check` passed. PENDING isolated v16 and v15 account-scope rejection with synthetic allocation data.

### Phase 9 allocation inventory and totals consistency

Reconciliation derives the inventory and decimal currency totals from
one allocation read and validates each row's account before counting it.
The existing regressions verify that reversals remain excluded from
active totals and that multiple mismatched-currency rows aggregate
correctly. The operator guide documents the shared read.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 81 tests. `git diff --check` passed. PENDING isolated v16 and v15 verification of the allocation read and decimal totals with submitted synthetic receipts.

### Phase 9 allocation audit reason reconciliation

Import and reconciliation share the allocation reason normalization.
Reconciliation reports a changed reason by field name, without including
the original or edited text. The focused allocation regression checks
reason drift and confirms that trimmed source reasons match persisted
values. The migration guide lists the audit reason among compared fields.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 81 tests. `git diff --check` passed. PENDING isolated v16 and v15 validation of persisted allocation reasons.

### Phase 9 commitment purpose reconciliation

Import and reconciliation share the commitment purpose mapping, including
the fallback to the source description and whitespace trimming.
Reconciliation reports the field name when the persisted purpose differs.
The recurring commitment regression covers both trimmed source text and a
changed purpose. The migration guide documents the comparison.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 81 tests. `git diff --check` passed. PENDING isolated v16 and v15 verification with persisted commitment purposes.

### Phase 9 schedule installment terms

Reconciliation compares the persisted purpose, currency, and installment
amount against the normalized import alongside calendar fields. Decimal
comparison treats formatting-only amount differences as equal. The
schedule regression covers a changed installment amount after cursor
advancement. The operator guide documents the added fields.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 81 tests. `git diff --check` passed. PENDING isolated v16 and v15 reconciliation of persisted schedule installment terms.

### Phase 9 manifest text validation

Manifest fingerprinting now handles invalid UTF-8 text and encoding
recursion failures as validation errors. The JSON reader also handles
parser recursion errors. Import and reconciliation reject these inputs
before document lookup. The focused test uses a simulated parser
recursion error after a fixed-depth fixture proved runtime-dependent.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 82 tests after fixing the fixture. `git diff --check` passed.

### Phase 9 manifest choice validation

The importer validates the JSON types of account priority and collection
target scope and status before looking up their allowed values. Invalid
structured values now produce actionable validation messages. The
focused regression covers arrays, an object, and a Boolean. The operator
guide documents the accepted input and priority default.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 83 tests. `git diff --check` passed. Isolated integration still requires a disposable v16 site with synthetic records, its own database and Redis, and no legacy app installed. Use a separate v15 fixture for compatibility and external CI for the full frontend checks.

### Phase 9 account status normalization

Migration shares the account status default between account imports
and later batches that resolve an account from its audit record.
Malformed Boolean, numeric, array, and object statuses are rejected.
The focused regression covers invalid values and blank defaults.
Updated the feature matrix to reflect the native recovery and migration
source now present and the outstanding isolated acceptance.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 83 tests. `git diff --check` passed. PENDING isolated v16 and v15 cross-batch schedule import using stored account audit records.

### Phase 9 minimum balance input validation

`recovery_migration.py` now distinguishes an omitted minimum balance
from malformed input. False, empty arrays, and empty objects no longer
silently lower the threshold to zero. The focused regression confirms
that apply rejects them before opening a savepoint or inserting records.
The migration guide documents the accepted values.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 84 tests. `git diff --check` passed. The required isolated integration and external acceptance remain pending.

### Phase 9 allocation parent validation

Reconciliation requires each allocation to reference a commitment in
the reviewed manifest before reading the allocation mapping. The
validation names the source allocation and avoids falling through to
a missing dictionary key when the native commitment link is also
absent. The focused regression verifies early rejection without writes.
Updated the operator guide.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 85 tests. `git diff --check` passed. Isolated migration acceptance remains pending.

### Phase 9 shared allocation preflight

Manifest validation now requires every allocation to reference a
commitment in the same batch before dry run, apply, or reconciliation
reads site documents. The shared check identifies the allocation when
its reference is empty or its source commitment was omitted. The focused
regression exercises both entry points and verifies early rejection.
The operator guide describes the shared check.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 85 tests. `git diff --check` passed. Isolated migration acceptance remains pending.

### Phase 9 shared promise follow-up preflight

Manifest validation checks that each referenced follow-up is included
in the batch and belongs to only one source promise. Dry run, apply,
and reconciliation report the offending promise before reading site
documents. The focused regression covers missing and reused references.
The operator guide documents this rule.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 86 tests. `git diff --check` passed. Isolated migration acceptance remains pending.

### Phase 9 persisted schedule calendar validation

Recurring commitment import now translates calendar overflow from a
mapped schedule into an operator validation error. The focused
regression covers overflow from a previously persisted schedule date
and the migration guide describes how to resolve the error.

`PYTHONDONTWRITEBYTECODE=1 python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy python3 -m unittest posawesome.posawesome.api.test_recovery_migration posawesome.posawesome.api.test_recovery` passed 87 tests. `git diff --check` passed. Isolated Frappe v16 and v15 cross-batch scheduling acceptance remains pending.

### Phase 9 acceptance execution dependency

Phase 9 requires a disposable ERPNext/Frappe v16 site with POS Awesome
installed from the candidate worktree and the separate Payment Recovery
app absent. It needs its own database and Redis, synthetic customers and
companies with distinct permissions, and synthetic submitted receipts
for migration and ledger comparison. A separate isolated v15 site is
required for compatibility. The frontend checks require an external
runner with locked dependencies, Playwright Chromium and access to the
synthetic site. QZ Tray and hardware checks require an isolated
test workstation.

The development session has source access and no authorized isolated
site or external runner to execute these checks. The 87 passing guarded
unit tests recorded above remain source-level evidence. The mandatory
runtime rows retain their existing PENDING or NOT RUN status.
