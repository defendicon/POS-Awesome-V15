# Feature Contracts

This file defines how major POS features are connected.

Codex must check this file before changing any related feature.

## Workspace Layout Contract

- Layout preferences change presentation only; profile-controlled visibility and sale actions retain their existing authorization and business behavior.
- Card widths retain the legacy 3–12 span representation but accept fractional spans. Button widths accept percentage numbers alongside legacy Auto/Single/Double presets. Never round saved continuous widths to layout columns.
- Table columns use pixel widths through the shared column-width composable. Cards and buttons share gap-aware percentage/pixel conversion so one pointer pixel produces one rendered pixel.
- Preview edits stay in memory until Apply. Cancel, scope changes, interrupted pointers and unmounts must stop active interactions and preserve the appropriate saved/preview snapshot.
- Preferences remain browser-local and scoped to the existing cashier/profile/view keys. No layout preference enters invoice, offline outbox, printing or report payloads.
- Motion must respect reduced-motion preferences and must never delay live pointer resizing. Automatic narrow-screen layouts remain responsive; explicit card widths can still be edited on narrow POS panes.

## Sales Workspace Contract

- The submitted-invoice workspace uses one server-authorized POS Profile and its company. The invoice query honors Frappe document read permissions and limits each page to 30 results.
- Sales Invoice and POS Invoice searches use the existing submitted-invoice query and item previews. The compact preview opens the ERPNext document using its original identity.
- A preview item opens paginated sales history for the authorized profile and company. The shared history query applies Frappe document match conditions to both rows and summary. The POS cart retains its existing company history scope.
- Orders, customer quotations, pending dispatch, and submitted deliveries awaiting billing reuse the commercial document sources. Their company and currency come from the authorized POS Profile. The pending dispatch queue uses delivery progress and includes orders already billed.
- The workspace provides previews and links to ERPNext documents. Submitted receipts use the same profile-aware browser/QZ print flow as POS Invoice Management. Raw receipt printing loads the saved server document. POS remains the entry for new sales, returns, and corrections.
- Sales Documents can open a draft Sales Order from a quotation or a draft Delivery Note from an order in ERPNext. Each mapping rechecks source read access, company, currency, document state, and target creation rights. ERPNext handles draft review, save, and submission.
- Eligible commercial documents can hand off invoice preparation to POS. Navigation carries only the source identity in memory. A cashier explicitly prepares the invoice after cart recovery in the matching profile, with an empty cart and an unlocked open shift. The server validates the profile's source setting and chooses its configured invoice type.
- Commercial conversions require source read access. Delivery Note creation and submission retain ERPNext target permissions. Quotation submission uses the selected source quotation.

## Payment History Contract

- PayView requests history for the selected customer, supplier or employee. The server uses the authorized POS Profile's company, checks party read access, and queries Payment Entries with Frappe document permissions.
- History shows submitted and cancelled Payment Entries with the original paid-from and paid-to currencies. Submitted rows reuse PayView receipt printing and each row opens the ERPNext document.
- The Journal Entries view matches the selected party on the journal's account rows and uses the same company and parent document permissions. The Party Statement shortcut opens ERPNext General Ledger filtered to that party and company when report access is available. Document links leave cancellation and amendment to ERPNext.
- Browsing history does not alter payment amounts, allocations, reconciliation, or the current payment form.

## Workspace Dashboard Contract

- Dashboard access uses the existing authorized POS Profile and active terminal supervisor checks. Today's sales use a permission-aware sum of company-currency invoice totals with the same filters as the linked lists. The tile shows Unavailable if no invoice source can be read. Sales and draft links carry the profile, company and relevant date or document status.
- Company-wide receipts, outgoing payments, outstanding invoice counts and pending order counts require the existing manager scope and profile setting. The drill-down uses the same filters as the permission-aware aggregate.
- Low-stock rows require a readable profile warehouse in the same company and readable items. The device sync count and review action reuse the existing offline invoice queue.

---

## 1. Pricing Contract

Pricing is linked with:

- Item master
- Item price
- Customer price list
- POS Profile price list
- POS Profile currency
- POS Profile company
- Pricing Rule
- UOM conversion
- Manual rate change
- Discount percentage
- Discount amount
- Tax calculation
- Cart total
- Payment total
- Sales Invoice payload
- Print receipt
- Offline cache

Rules:

- Price must be resolved from one shared pricing flow.
- Manual rate should not be overwritten unless ERPNext behavior requires it.
- Customer price list should take priority over POS Profile price list when configured.
- Pricing changes must check POS Profile price list and customer-specific price list priority.
- UOM conversion must not inflate or deflate prices incorrectly.
- Multi-currency conversion must be handled consistently.
- Discount percentage and discount amount must not fight each other.
- Cart totals, payment totals, invoice payload, and printed totals must match.

---

## 2. Discount Contract

Discount is linked with:

- Item row
- Cart summary
- Invoice total
- Additional discount
- Payment screen
- Print receipt
- Backend invoice payload

Rules:

- Discount percentage and discount amount must remain synchronized.
- Changing one discount field must not reset item rate incorrectly.
- Zero rate should not be created unless explicitly allowed.
- Total discount must match printed and submitted invoice values.
- Discount logic should not be duplicated across screens.
- Under the POS Profile's `POS Supervisor Override` below-cost policy, draft
  invoice saves may defer pending approval so PAY can open the payment screen.
  Explicit approval on a draft still requires server authorization and a reason.
  Submission APIs (including background submission) and document submit hooks
  must require approval and record the server-resolved actor and floor details.
  Draft validation must not cache success that bypasses submission checks.
  Block, missing-cost, locked-item, and non-discountable policies still apply.

---

## 3. Cart Contract

Cart is linked with:

- Item search
- Barcode scan
- UOM selection
- POS Profile warehouse
- POS Profile customer
- POS Profile company
- Batch/serial logic
- Stock validation
- Pricing
- Discounts
- Taxes
- Payments
- Offline storage
- Sales Invoice creation
- Printing

Rules:

- Cart state is the source for visible cart data.
- Derived totals must be calculated consistently.
- Avoid separate total calculation logic in multiple screens.
- Cart should survive offline/online transitions safely.
- Large carts must remain performant.
- Cart defaults must respect POS Profile configuration.

---

## 4. Offline Cache Contract

Offline cache is linked with:

- Items
- Prices
- Customers
- Stock
- POS Profile
- POS Profile configuration
- Cart
- Sales Invoice sync
- Printing
- App version updates

Rules:

- Cached data shape must match API data shape as much as possible.
- Missing or stale cache must not crash the app.
- New build/version changes must not leave old IndexedDB data in a broken state.
- Sync transformations must be backward compatible where possible.
- Offline mode must use the same business rules as online mode wherever possible.
- Offline cache must refresh safely when POS Profile configuration changes.
- Offline pricing data must not depend on a record having been used online
  previously.
- Item Prices must preserve price list, UOM, currency, customer, and validity.
- Pricing Rule sync must include customer/group rules before a customer is
  selected offline.
- Multi-currency sync must cover price-list, invoice, company, and payment
  account currencies, including dated Currency Exchange records.
- Disabled, deleted, or out-of-scope pricing records must be removed locally.
- Offline cashier switching uses PIN-encrypted, server-signed grants scoped to
  the authenticated terminal user and authorized POS Profile. Cached names and
  client-supplied cashier fields are never replay authorization.
- Offline grants allow sales for the POS Profile's configured duration after
  preparation (1–168 hours, default 24). Duration changes apply to newly issued
  grants. Sync validates the
  sale capture instant against the grant and rechecks enabled status, profile
  membership, and PIN version. Valid sales may replay for up to 30 days.
- Offline switching does not grant supervisor permissions or create a new
  Frappe login/opening shift. The next online sale requires online PIN verification.
- Invoice posting date/time is captured before offline persistence and printing,
  using the site timezone when available. Explicit manual posting controls are
  preserved; retries must never replace sale time with reconnect time.
- Recovery acknowledges an invoice only with a named submitted document
  (`docstatus`/numeric `status` 1). Drafts, lost responses, exhausted retries and
  active sync leases remain pending/reviewable. Manual retry keeps the original
  request identity; reconciliation verifies the server before local completion.
- Pending counts include dead-letter and outbox-only records. Coordinator
  adoption preserves legacy requests and serializes cross-tab delivery claims.
- A local invoice may be deleted only before any send attempt; both queue copies
  and its local stock reservation must be handled together. Uncertain sends
  require reconciliation. Cache clearing must preserve unsynced writes and carts.
- Cart recovery is isolated by terminal user, cashier, company, POS Profile,
  warehouse, opening shift and browser tab. It reuses the invoice builder/loader,
  retains request identity and never restores a queued/completed sale as a new
  cart. Credentials and supervisor approvals are not restored from cart snapshots.
- After browser-session loss, adoption is explicit, requires an empty current
  cart and the identical terminal/cashier/POS/opening scope, and uses browser
  ownership locks to avoid taking a live tab's saved cart. The source remains
  intact until invoice loading and destination persistence succeed. Old snapshots
  without ownership evidence are retained for review, never guessed to be idle.
- POS Profile controls maximum offline cache age, Warn/Block behavior and
  explicit offline customer-credit redemption. Missing/stale records are never
  labelled fresh merely because a snapshot exists.
- Sync adapter completion must carry the same profile/company/warehouse scope
  into the coordinator's persisted state. Readiness displays and checkout share
  that evidence; legacy null scopes require an online refresh, not an automatic
  freshness upgrade. Recovery customer labels must never rewrite queued payloads.
- Local stock uses signed stock-UOM quantities. Refreshing server stock retains
  this device's unresolved reservations; availability on another disconnected
  terminal cannot be guaranteed and server stock checks remain authoritative.
- Cashier handover summaries/logs describe this device's offline sales for the
  current opening shift, grouped by currency. They do not create an accounting
  closing balance or change the opening-shift owner. An active exchange cannot
  move to another cashier.
- Invoice recovery supports Sales Invoice/POS Invoice only. Orders and quotations
  must retain their own online submission workflows.
- Safe Refresh flushes the scoped cashier cart and persistence queue, presents
  pending-work counts, and rechecks before navigation. Active payment/recovery,
  exchanges and sync operations block it. It never clears cache or submits work;
  expired delivery leases remain durable and do not permanently block reload.

---

## 5. Printing Contract

Printing is linked with:

- Cart data
- Invoice data
- Customer
- Taxes
- Discounts
- UOM
- Payment methods
- QZ Tray
- Browser print
- ERPNext print format
- POS Profile print format
- POS Profile letter head

Rules:

- Printed totals must match submitted invoice totals.
- QZ Tray and browser print should use the same final invoice values.
- Receipt formatting changes must not change business calculations.
- Print output should not calculate totals differently from the invoice payload.
- Print settings should respect POS Profile configuration where applicable.
- Pending offline receipts can be reprinted from the durable recovery queue.
  Copies show their request identity and pending/draft status, retain original
  dates and amounts, and must not mutate the invoice, stock or delivery state.
  Server-draft copies require the profile's existing draft-print permission.
- Local raw printing must not fetch a replacement server document. Offline HTML
  and raw QZ receipts share paid/change normalization; uncertain QZ failures
  require explicit browser-fallback consent. Synced official receipts retain the
  server history/print workflow, not the local pending request ID as a docname.

---

## 6. Customer Contract

Customer selection is linked with:

- Customer price list
- Credit limit/outstanding balance if implemented
- Cart pricing refresh
- Taxes
- Discounts
- Sales Invoice payload
- Payment screen
- Print receipt
- Offline customer cache

Rules:

- Customer change must refresh all dependent pricing/tax fields safely.
- Customer-specific price list must be respected.
- Offline customer data must not crash pricing logic if optional fields are missing.

---

## 7. UOM Contract

UOM is linked with:

- Item master
- Barcode
- Price list
- Conversion factor
- Stock quantity
- Rate
- Discount
- Cart total
- Sales Invoice payload
- Print receipt

Rules:

- UOM conversion must be applied consistently.
- Rate must not be inflated because of wrong conversion direction.
- Quantity, stock, and invoice payload must use compatible UOM data.

---

## 8. POS Profile Contract

POS Profile is linked with:

- Company
- Warehouse
- Cost Center
- Customer
- Customer price list fallback
- POS Profile price list
- Currency
- Taxes and Charges
- Payment Methods
- Write Off Account
- Change Amount Account
- Stock validation
- Item filtering
- Customer filtering
- Offline cache
- Sync logic
- Sales Invoice payload
- Print format
- QZ Tray receipt
- POS opening and closing

Rules:

- POS Profile must be checked before changing any POS behavior.
- Do not hardcode company, warehouse, price list, payment method, tax, or print behavior.
- Customer-specific price list should take priority when configured, then POS Profile price list should be used as fallback.
- Stock, warehouse, and invoice payload must respect POS Profile configuration.
- Payment screen must respect payment methods configured in POS Profile.
- Print and receipt logic must respect POS Profile print settings where applicable.
- Offline cache must load and store POS Profile-dependent data safely.
- Custom POS Profile fields must be considered when present.

---

## 9. Item Exchange Contract

Item exchange is linked with:

- Original submitted Sales Invoice
- Return Sales Invoice
- Replacement Sales Invoice
- Customer and receivable account
- Pricing, discounts, taxes, UOM, and stock validation
- Payment difference and customer credit
- POS Profile return and exchange settings
- ERPNext payment reconciliation
- Printing, reports, and exchange audit records

Rules:

- Return and replacement documents must be submitted together in one online request.
- Both documents must use the same company, POS Profile, customer, and currency.
- The customer pays only the positive difference after applying the return credit.
- Excess return value remains customer credit unless an explicit refund flow is implemented.
- Exchange submission must be idempotent and must not use the offline invoice outbox.
- ERPNext/Frappe version 15 and 16 must use their supported credit-note reconciliation contract.
- POS Invoice mode must remain disabled until an equivalent reconciliation path is verified.
- Cancelling an exchange must reverse the reconciliation journal before cancelling the replacement and return invoices.
- Completed exchange audit records must not be deleted until every linked submitted document has been cancelled.
- An in-progress online exchange must survive a same-tab refresh without changing cashier, POS Profile, company, or opening shift scope.
- A lost submit response must recover the completed exchange by client request ID instead of creating another return or replacement invoice.
- Persisted exchange state must be cleared when the exchange finishes, is cancelled, expires, or belongs to a different cashier/POS scope.

### Purchase Management read access

Purchase history resolves the authorized purchase-enabled POS Profile and its
company. Order lists and detail checks use Frappe read permissions. Related
receipt and invoice links use Frappe list permissions. The payable display
requires complete read access to the related invoices and advances and shows
Unavailable when that amount cannot be determined from permitted records.

### Barcode label audit and verification

Label audit writes use the authorized POS Profile, its company, and the
authenticated operator. The barcode verification dialog uses the active
profile. History and statistics show that operator's scoped logs. Verification
checks the stored log scope and compares the submitted scan with the saved
barcode. Browser, QZ HTML, and raw output continue using the existing print
pipeline.

### Cash Movement shift context

The cash movement view clears previously loaded context and cash history when
the profile or opening shift changes. Responses started under the previous
scope cannot restore those records. The current shift is required for the
existing posting and reversal workflow, and the device sync queue remains
available for review after a scope change.

Cash & Shift history reads native submitted opening and closing records under
the authorized POS Profile and company. Operators see their own shifts;
profile managers can see other shifts where Frappe grants read access.
Closing links and totals require read access to the closing record. Totals
use company currency. Viewing history does not require an active shift.

### Document-sourced labels

Barcode Printing can import accepted items from readable submitted Purchase
Receipts in the authorized POS Profile company. Returns are excluded. Receipt
labels match the barcode to the receipt UOM, allowing an unqualified barcode
for the stock UOM. The import preview accepts positive whole label counts and
retains the source document, warehouse, and available row batch. The existing
queue, serialization, and print pipeline handle output. Sales Order, Delivery
Note, and BOM imports use the same profile scope and native read permissions.

Purchase item rate hints resolve the same authorized purchase-enabled profile
and company as purchase history. Supplier price hints use readable Item
Prices for the selected supplier or shared prices in its buying price list.
Invoice hints use submitted, readable invoices in that company. The frontend
keys rate hints by profile, company and supplier, and ignores stale responses
after a scope change.

Purchase lines offer a read-only supplier comparison for the selected item.
The comparison reuses the last-invoice query and applies the same company and
invoice permissions, plus Item read permission. It returns up to 50 recent
supplier, UOM, and currency combinations from submitted non-return invoices,
with the latest rate and source invoice for each. It does not convert rates
or apply them to the purchase draft.

### Company aging reports

The Finance report tab links to native Accounts Receivable and Accounts
Payable for an authorized company-wide reports scope. Each link requires
the corresponding enabled Report and native report access. The link passes
the authorized company and the selected period end as the aging date. Native
ERPNext executes the report and applies its own export permissions.

Purchase Management can prepare native Purchase Returns and Debit Notes from
linked submitted receipts and invoices. It checks read access to the source,
create access for the return document type, and the purchase-enabled profile
company. ERPNext calculates remaining return quantities and opens an unsaved
Desk draft for review. The workspace action does not post stock or accounting.

Company-wide Sales reports show submitted Payment Entry receipts and outgoing
payments for the selected period. Counts and company-currency amounts use
the same permission-aware query and filters as the operational Dashboard.
The links open the corresponding ERPNext Payment Entry lists, whose native
permissions also govern exports. POS tender and invoice payment analytics
remain separate.

Selected purchase lines show pending receipt quantities for the chosen
destination warehouse. The query applies native Purchase Order read
permissions and the authorized profile company. It sums the remaining
quantity from submitted open order lines using the stored stock-unit
conversion factor, excluding supplier-delivered lines. These quantities
are informational and do not change receipt or inventory calculations.

The Finance tab reports submitted expenses, deposits, opening shifts and
closing shifts for the selected month and authorized POS Profiles. Native
document read permissions apply to each aggregate. Expense and deposit
totals use the company currency. Each metric opens the same company,
profile, date and document-status filters in Desk.

Purchase writes resolve the assigned server-side POS Profile and company
before reading or changing transaction records. The existing feature flags
still control delegated purchase actions. Updating an existing draft
requires native write access. Follow-up actions require native read access
to the submitted order, and invoice payment references must match the same
company and supplier and be readable. The standard ERPNext posting sequence
remains authoritative.

Purchase Management applies the pending receipt and pending bill predicates
before querying a page. It pages in modification and document-name order,
and cancels superseded results when the active tab or profile changes.
Payable summaries cover the displayed page and group known amounts by
document currency.

Purchase Management distinguishes an unbilled order from a fully settled
linked invoice. It uses a purchase-order advance reference only when there
are no submitted linked invoices for the same company and supplier.
An invoiced order with no positive outstanding amount rejects the payment
action before creating a Payment Entry.

Purchase supplier metadata is applied only while the requested supplier,
POS Profile and company still match the active draft. Draft restoration
uses the same supplier lookup as manual selection.

Purchase item and supplier lookup uses native list permissions. UOM
details are fetched only for visible items. The shared supplier lookup
also applies these permissions when called from Payments.

The Dashboard low-stock preview applies native Item match conditions before
limiting the results. Warehouse read access and profile-company validation
are required before querying stock.

Supplier invoice analytics require company-wide Reports scope and native
Purchase Invoice read access. Totals, supplier rankings, and daily trends
all apply the same Purchase Invoice match conditions.

Detailed Reports invoice queries apply native invoice read permissions
before aggregating across the selected company and profiles. Consolidated
POS invoices retain the existing exclusion from invoice totals.

Stock movement reporting aggregates ledger rows only from readable
warehouses in the selected company and profile scope. Native Stock Ledger
Entry and Item read conditions apply before aggregation. Stock Entry purpose
and Item labels use native list permissions.

Inventory Status and reorder suggestions derive stock totals from readable
company warehouses and apply native Item and Bin restrictions before summing.
Stock Movement shares the warehouse authorization helper.

Sales summaries scope opening balances and closing snapshots to readable
shift documents. Branch stock totals use readable warehouses, Items, and
Bins within the report company.

Dashboard and detailed Reports share the low-stock query. It resolves
readable warehouses in the report company and applies Item and Bin read
conditions before sorting and limiting the results.

Reorder suggestions show the first readable supplier in the existing
preference order. A suggestion remains visible when no supplier can be read.

The Reports profile selector and profile-scoped aggregates use enabled POS
Profiles returned by Frappe's permission-aware list in the authorized company.

Sales Documents clears previous results, pagination and authorized receipt
context before loading another query or POS Profile.

Payment History distinguishes an empty list from missing Payment Entry read
permission. Journal history and statement permissions are checked separately.

Purchase Management marks the payable total unavailable when linked invoice
currencies do not match the order currency. An invoice in a different
currency must be paid through native ERPNext Payment Entry.

Before creating any simplified purchase payment, the server checks that
all referenced documents, the supplier payable account and the selected
tender accounts use one currency. Cross-currency payments use native
ERPNext Payment Entry.

Purchase invoice settlement credits the payable account recorded on the
invoice. Order advances use the supplier account for the company. Invoices
with different payable accounts are settled through native Payment Entry.

Purchase submission and Purchase Management share settlement reference
selection and tender capping. The cap uses current invoice balances or the
unbilled order balance after existing advances.

Purchase submission and management check positive tenders against the
server-loaded POS Profile payment methods before document processing.

Workspace purchase settlement locks the Purchase Order and uses locking
reads of existing invoice references and advances before capping tenders.
The surrounding ERPNext transaction owns commit and rollback.

Purchase settlement revalidates submitted status and company after locking
the order. Closed, cancelled and held orders are unavailable for workspace
settlement.

Workspace receipt and invoice follow-ups share the purchase order lock and
status check. Billing uses current billed line quantities while previews
continue to use ordinary reads.

Purchase Management uses server-provided follow-up eligibility for Receive,
Bill and Payment actions. Held orders remain visible in All and are
excluded before paging actionable orders.

## Native recovery records

Recovery is company-scoped and disabled until an Accounts Manager, System
Manager or Administrator enables it. Company and Customer document access
are mandatory. The POS Awesome Recovery Officer role grants recovery API
eligibility and limits officers to assigned customer accounts. Sites must
grant the officer access to the applicable ERPNext Company and Customer
documents. Recovery does not require a POS profile or shift.

The `posawesome.posawesome.api.recovery` endpoints use company settings,
company/customer accounts, follow-up events and one-time commitments.
Writes use POST. Enrollment locks the settings row and checks a unique
company/customer key. Follow-ups lock the recovery account so the history
event and next follow-up date are saved together. Promised follow-ups
record and link a dated commitment in the same request. Amounts are in
company currency. History and commitments are paged independently.
Native records have no ordinary DocType permissions by default. The
service checks access before using elevated document operations.
Install/migrate removes Frappe's implicit System Manager DocPerm grants for
all eleven native Recovery types. Shared permission/query hooks also deny
generic resource access, including site-added grants, before Frappe can apply
a DocShare fallback. Operational APIs retain their Company, Customer, officer
and manager checks. Administrator retains
Frappe's built-in superuser authority.

The current APIs do not post ERPNext receipts, modify party balances,
change POS tender processing or write to the POS offline queue. The
separate Payment Recovery app serves as a read-only design reference.
This implementation uses new source and DocTypes with POSA-prefixed names.

Company settings can select a subset of the standard follow-up outcomes.
An empty list restores the standard defaults. The outcome endpoint
returns the required fields for each enabled outcome.

Schedules generate individual commitments by daily, weekly, monthly or
custom day intervals. Monthly generation retains the original day of
the month and uses the last valid day in shorter months. Generation
defaults to today, allows up to 366 days of look-ahead and returns at
most 31 newly generated obligations per request. A locked cursor makes
retries safe. Stopping a schedule ends further generation. Existing
obligations remain available for explicit revision.
Rescheduling preserves the original and creates a linked successor for
the unpaid amount. Open commitment status is computed from site date,
due date and fulfillment.

`recovery_allocation.allocate_receipt` accepts a submitted Payment Entry,
an explicit map of commitment IDs to amounts, a request ID and a reason.
It requires receipt read permission and recovery account access. Current
matching supports same-company, same-customer receipts in company
currency with a receivable source and equal paid and received amounts.
Tax, deduction and unsupported currency cases require review. Receipt
and commitment balances cap allocation. Reusing an identical request
returns its original allocation IDs, including reversed allocations.
Authorized reversals and Payment Entry cancellation preserve the
allocation record and reduce fulfillment. Reversing a payment matched
to a rescheduled commitment flags the original for review because the
replacement covers only the balance known when it was created.

Recovery managers can search eligible customers by name or ID. Discovery
scans up to 50 readable customer records per request and returns a
continuation offset even when eligibility filters leave the page empty.
It excludes enrolled, disabled, configured and optionally internal
customers. The minimum applies to positive, visible, company-currency
Sales Invoice outstanding. Explicit enrollment still supports customers
without an open invoice for manual workflows. Reconciliation returns
visible positive invoice outstanding, invoice due-date overdue amounts
and remaining commitments by currency. Its excess flag is an operational
comparison with visible invoices. Net ledger balances, credits and
payment-term aging require the ERPNext accounting reports.

Receipt history uses ERPNext list permissions. Allocation history
requires read access to the named receipt and the recovery account.
Managers can opt in to single-invoice matching. The operation requires a
single full Sales Invoice reference and exactly one open invoice-linked
commitment with enough remaining capacity. It returns a review result for
ambiguous cases and leaves balances unchanged. The caller invokes the
operation explicitly. Ambiguous matches create a durable review case.
Repeated attempts reuse an open case for the same receipt and issue.
Receipt review history requires read access to the receipt and recovery
account. Managers can dismiss a case with a reason or close it as
allocated once an active allocation exists. Closing a case does not
change receipt or commitment amounts. A manager can acknowledge a
rescheduled commitment's reversal flag with a reason after reviewing the
replacement and any needed manual adjustment. Scheduled matching remains
an advanced automation task.

The enrolled-account queue scopes every scan by company and officer, then
applies native Customer read permissions before querying commitment dates.
It supports search, group, officer and priority filters. Due, upcoming and
overdue buckets use unpaid open promises. Accounts can appear in several
buckets when separate obligations fall on different dates. All Customers
lists enrolled accounts. Discovery lists eligible customers for enrollment.
The continuation offset counts scanned accounts, including rows that the
user could not read. A sparse page can still have a continuation.
Managers can configure exact Customer Group exclusions for discovery and
enrollment, including groups used for employee accounts.

Queue requests can match a commitment status and inclusive due-date
range. Date and status constraints apply to the same commitment.
Overdue includes unpaid and partially paid overdue promises. Broken
Promises selects overdue commitments with no receipt fulfillment.
Company workflow defaults supply the enrollment priority and a suggested
follow-up date. Officers still confirm the next date when recording a
follow-up that requires one.

Recovery Center opens from the operational Workspace Home. The server
returns enabled companies intersected with readable Companies for the
recovery roles. The operational Desk Page admits Recovery Officers
independently of the POS billing page. The view loads account history
and commitments in place and reports unavailable balances without
blocking follow-up entry. Follow-up and promise saves use explicit
online POST requests. Save & Next moves to the next account after the server confirms the
save. It prefetches up to three continuation pages before saving so the
write cannot shift the next offset.

The Recovery Center opens a native ERPNext Payment Entry draft with the
selected company and customer when the session can create receipts.
ERPNext validates, saves and submits the draft through its normal flow.
The Center also exposes scoped receipt and allocation history, invoice
and ledger links, and explicit matching of an existing receipt to a
selected commitment. The match action retains a request ID when an
identical request is retried after an unconfirmed response.

The account panel can create, generate and stop recurring schedules and
revise unresolved commitments with a reason. Rescheduling requires a new
due date. Manual generation reports when another batch is needed.
Queue controls expose group, priority, commitment status and inclusive
due-date filters in addition to customer search and queue selection.

Reminder previews render eight English and Urdu templates. Statements
use visible outstanding invoices by currency. Promise reminders require
a matching open commitment. Acknowledgments require read access to a
submitted customer receipt. Users can copy the preview or open WhatsApp
when the Customer record supplies an international-format number.
Opening WhatsApp leaves sending to the user.

Recovery Center shows totals for the most recently loaded queue page,
with amounts grouped by currency. It displays the remainder due today,
posted customer receipts today, visible invoice outstanding, overdue
commitments and due follow-ups. Each metric request reapplies account
and Customer access. Financial totals also require native document
read permissions. Managers with User read access can filter by assigned
officer. Receipt matching can be reversed with a reason without
cancelling the underlying ERPNext receipt.

The receipt panel can run configured invoice-reference matching and
display persisted review cases. Managers can resolve cases with a reason.
Account details show permitted Customer contact fields, the native credit
limit, the next follow-up date and the latest readable posted receipt.

Managers can search eligible customers and enroll them from the Center.
Enrollment defaults to the signed-in manager and the company priority.
The follow-up form suggests the company's configured interval when the
selected outcome requires a next date. The officer can change that date
before saving.

Recovery managers can enable reassignment per company from the account
panel. It defaults to disabled. Reassignment checks the expected current
officer and verifies that the receiving officer is enabled and can read
the Company and Customer. The account update and assignment history
record are saved in the same transaction. History records the actor,
previous and new officers, timestamp and reason.

Managers can create and archive company, officer and customer collection
targets in the Recovery Center. Officers can view their own officer
targets. Achievement measures visible submitted receipt allocations
within the target posting-date range and currency. Reversed allocations
are excluded. Each allocation captures the assigned officer when the
match is made, so later reassignment leaves attribution intact. Earlier
allocations without attribution count toward company and customer targets.
Achievement is paged and the UI offers continuation when more receipts
remain.

Managers can enable collection forecasting per company. The account
forecast combines the remaining balance on open commitments with future
installments that have yet to be generated. The schedule cursor prevents
double counting recorded installments. Past-due open balances appear
separately. Expected receipts are grouped by date and currency and are
estimates, with a 30-day default and a 91-day maximum.

Recovery forecast snapshots store a server-calculated account forecast
with its dates. Capturing unchanged data reuses the existing snapshot.
Reading a snapshot rechecks current account access. Managers may enable
a separate behavioral estimate. It scales expected cash in by each
currency's observed fulfillment ratio from the prior 90 days, with a
minimum of three due open or fulfilled commitments. The estimate never
adds to the committed or projected cash-in amounts.

The Recovery Report uses the existing account queue's company, officer
and Customer restrictions. Each report page reconciles remaining and
overdue promises against readable open invoice balances by customer and
currency. Excess is the positive difference between remaining promises
and visible outstanding. Financial columns are omitted without Sales
Invoice read access. Companies with forecasting enabled also see the
expected collections for the current page.

Managers can opt in to hourly generation of recurring commitments per
company and configure a lead time of zero to 30 days. The scheduler
processes at most 20 eligible schedules per run and uses the same locked
cursor as manual generation. Each schedule's changes commit separately.
This job creates recovery commitments only.

Managers can enable hourly in-app follow-up reminders independently of
recurring commitment generation and set a lead time of zero to 30 days.
Eligible accounts appear in Scheduled Reminders under existing queue
permissions. Each follow-up date is marked once. Saving a follow-up
clears the marker. This job sends no external messages.

The Inventory workspace opens from Workspace Home when the user can read
Item, Warehouse and Bin. Stock browsing checks the selected Company's
read permission and requires a readable, enabled, non-group warehouse
from that company. Item and Bin reads use native list permissions.
Item creation and stock movement actions open native ERPNext drafts for
authorized users. The Stock Ledger action uses the native report.

Inventory details show warehouse-specific reorder rules, Item barcodes,
readable general price-list entries, eligible batch quantities with
expiry, and readable serials in the selected warehouse. Price, batch and
serial previews are capped at 30 rows per source. History uses ERPNext's
item-wise sales and purchase reports. Authorized users can open a native
Stock Reconciliation draft.

Parties opens from Workspace Home for readable Customer or Supplier
types. The directory uses native named-party permissions. The quick panel
checks the selected Company, party document and field permissions before
displaying contacts, primary address, credit limit or open invoice totals.
Native documents and reports handle editing, statements and histories.
Recovery Center opens with the selected customer as its search filter
and reapplies recovery scope.

The Purchases workspace provides shift-independent history for readable
orders, receipts and invoices, including pending receipt, pending billing
and return filters. Supplier history opens this workspace with the chosen
company and supplier. New documents and follow-up actions use the native
ERPNext forms. Existing POS Profile purchase controls apply to the POS
purchase workflow. Inventory can filter a page to readable Bin rows
with nonpositive projected stock.

Workspace Search combines authorized module commands with prefix record
search in the selected Workspace Home company. Company filters apply to
transaction records. Master data and transaction results use native read
permissions. The search requires at least two characters and returns at
most five records per readable type. Alt+K opens the dialog on the
operational workspace when focus is outside editable fields. Arrow keys
and Enter select a result.

Workspace Home stores favorite module IDs, recent module IDs and the
search shortcut locally by signed-in user and selected Home company.
Stored modules are intersected with current authorized commands before
display. Search supports Alt+K, Alt+Shift+K or disabling the shortcut.
The listener ignores editable fields and active dialogs and only runs
while Workspace Search is mounted.

Workspace Home offers quick creation for supported DocTypes when the
session has native create permission. The action opens the native Desk
form. Recovery users can explicitly save and restore one queue filter
set per user and company. The filter set includes queue, priority,
commitment status and date bounds. Customer searches and officer
identifiers are excluded from local storage.

My Saved Drafts shows up to 20 native ERPNext drafts owned by the current
user in the selected company, subject to native document permissions.
It fetches only when opened and links to the original Desk forms.
These draft links carry no local copy of transaction data.
