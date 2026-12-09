# Optional standalone recovery migration

The migration is an operator-invoked utility for isolated acceptance.
It consumes a prepared JSON export and has no runtime dependency on the
separate Payment Recovery app. Source schemas were inspected read-only.
No legacy source code was copied.

The current importer accepts version 1 manifests with a stable
`source` identifier, a target `company`, and up to 500 records across
`settings`, `accounts`, `schedules`, `commitments`, `allocations`, `follow_ups`, `assignments`, `targets` and `snapshots`. Include the source
`name` and mapped target `company` on every row. Keep exported data in
private storage. Use an isolated native site under a System Manager
session and keep native recovery disabled for the company.

Call `posawesome.posawesome.api.recovery_migration.import_legacy_export`
with the decoded manifest. It defaults to a read-only validation plan.
Inspect every outcome before invoking an isolated apply with `apply=True`.
The source identifier and record names must remain stable across batches.
The import records a source fingerprint and refuses changed or missing
mapped records. It also refuses to overwrite native account or settings
records. An apply failure rolls the batch back to its savepoint. Preserve
the isolated site's backup to reverse a successfully committed batch.

On the isolated bench, open `bench --site <isolated-site> console` as a
System Manager. Read the manifest from private storage so record contents
stay out of command arguments. For example, in the console:

```python
from pathlib import Path
from posawesome.posawesome.api.recovery_migration import import_legacy_export, reconcile_legacy_export

manifest = Path("/private/path/synthetic-export.json").read_text(encoding="utf-8")
plan = import_legacy_export(manifest)
```

Inspect the plan privately. In a clean console transaction, call
`import_legacy_export(manifest, apply=True)` and inspect the result before
calling `frappe.db.commit()`. Call `frappe.db.rollback()` to abandon an
uncommitted apply. After commit, rerun the same manifest and reconcile
using `reconcile_legacy_export(manifest)`. Pass the complete original
batch, including the active allocations that make up each commitment's
received amount.

Schedules must use a native-compatible calendar. Include the generated
installment count and last generated due date. Normalize weekday and holiday
exceptions before importing. Imported installments must match the schedule's
original calendar and cursor.

Include each paid commitment and all its allocations in the same batch.
Dry run, apply, and reconciliation check that every allocation references
a commitment in the same manifest before reading site records.
Active allocation amounts must equal the commitment's recorded fulfillment
and fit within the submitted receipt's remaining capacity. Reversed
allocations retain their reversal reason, actor and timestamp. Supply
`reversed_on` as a destination-site local ISO date-time with seconds and
no timezone offset. Dry run validates the timestamp. The importer
associates existing receipts with recovery records and posts no accounting
entries. Assignment rows preserve the previous and new officer and reason
without changing the imported current assignment. The mapping record
retains selected legacy actors, dates and source references. Targets
support company, officer and customer scope. Forecast snapshots require
account-level rows normalized to date, committed and recurring amounts
and an overdue amount list. Company-only snapshots must be retained
separately if their original export cannot be split by account.

Native follow-up and assignment history use the supplied legacy event time
and actor. Export `followup_datetime` and `assigned_on` as ISO date-times
with seconds in the destination site's timezone, without a timezone
offset. Map `followup_by` and `assigned_by` to existing destination users.
Omitted fields use the import time or operator as applicable. The import
operator remains recorded as the modifier and on the migration mapping.

When a promise has a legacy `source_followup`, include the matching
Promised follow-up in the same batch. Replay also requires both rows
when the saved follow-up is linked to a promise. The importer links the two native
records and validates that both belong to the same recovery account.
Replay verifies that mapped settings and collection targets still
belong to the manifest company. An identical replay leaves saved records
alone, including receipts that
were cancelled after import. An altered legacy row fails validation.

Dry run and apply return `manifest_reconciliation`, with row counts by
action and decimal-string totals by currency for promises, received
amounts and active allocations. These totals describe the validated
export batch. Compare them with persisted recovery records and the
unchanged ERPNext ledger in the isolated acceptance environment.

After apply, call `reconcile_legacy_export` with the same manifest on the
isolated site. This read-only report verifies source fingerprints and
account scope. If a mapping or its target is missing, the report identifies
the source row and record type. It then compares current native commitments and active
allocations with the original manifest. Review the listed differences
after any later payment reversal or new allocation. The
`different_allocations` list identifies mapped allocations whose receipt,
amount, currency, audit reason, reversal status or credited officer differs, even when totals still
agree. The `different_schedules` list reports changes to the imported
recurrence frequency, intervals, date boundaries, purpose, currency,
and installment amount. Normal cursor
advancement and stopping a schedule are excluded from this comparison.
The `different_targets` list reports changes to collection target dates,
currency, amount, or archive status. The `different_settings` list reports
changes to the balance threshold, follow-up interval, and exclusions.
Operators can enable native recovery after migration without producing
a settings difference. The `different_accounts` list reports changes
to the officer, priority, and next follow-up date. The date comparison
uses the same legacy status rules as import. The `different_follow_ups`
list identifies changes to normalized outcomes, follow-up dates, and
remarks. It reports field names without including remarks.
`different_assignments` reports changes to officers or assignment reasons.
`different_snapshots` reports changes to the date window, fingerprint,
or decoded forecast payload, including invalid stored JSON.
ERPNext ledger comparison remains a separate isolated acceptance
check.

Dry run checks Currency links, required receipt references and reversal
actors. If a schedule is already mapped, dry run also checks that a new
installment would not duplicate an existing native occurrence. Apply
rechecks occurrence uniqueness before insertion.

Allocation rows require a nonblank mapped Payment Entry name. Apply
locks receipts in Payment Entry name order, so reversing the order of
allocation rows in an export does not reverse the lock order.

The generated cursor and its last occurrence must fit the native
calendar. An imported installment must fall on or before the end date,
including when the batch references a previously imported schedule.

Supply `allocated_on` in the same site-local format and map
`allocated_by` to the user who performed the allocation. They appear
in native allocation history. For officer target attribution, use
`credited_officer` for the historical officer when known. An omitted
field uses the source commitment's assigned user. An explicit null
leaves the allocation unattributed.

An unchanged mapping can be replayed after the source assignee is
disabled or a linked invoice is cancelled. New accounts still require
an eligible officer, and new commitments require submitted linked
invoices. Replay still checks linked invoice read permission and
company/customer scope.

When an export repeats a mapped account row, replay checks the current
native account's company and customer against the source before using
the mapping for child records.

Reconciliation rejects a mapped allocation if its native account
differs from the linked commitment's account or the source customer
differs from that account's customer.

Settings accept newline-separated `excluded_customers` and
`excluded_customer_groups` using destination record names. The importer
applies the same normalization and read permission checks as native
settings. Supply a follow-up interval from 1 to 366 days when specified.

Active collection targets can span up to 367 calendar days inclusive,
matching native target creation. Inactive targets retain their original
valid date windows and are imported as archived history.

Snapshot rows are grouped by date and returned in chronological order.
Overdue entries are summed in the snapshot currency. Optional
`generated_on` and `generated_by` preserve the snapshot's creation time
and actor using the same rules as other history records.

A JSON syntax error reports the line and column when the parser supplies
them. A fulfillment mismatch identifies the source commitment to review.

When `scheduled_installments` is positive, the final installment sets
the native end date. A live Fixed Outstanding schedule can continue
automatically if all installments have the same amount. Normalize an
adjusted installment into separate obligations before importing.

An initial assignment can omit `previous_officer`. Native history shows
“Unassigned” as its starting state. The new officer must map to a known
user. Apply schema synchronization on the isolated target before import.

JSON object fields must be unique, including within rows. Use the
integer `1` for the version and a nonblank source name for each row.
Validation rejects ambiguous exports before looking up records.

Apply and the native company settings editor serialize on the Company
row. Apply rechecks the current enabled flag while holding that lock.
Dry run does not acquire those locks.

After acquiring the company lock, apply uses current reads for migration
mappings and their targets. This lets a waiting apply see mappings
committed by an earlier batch. Dry run and reconciliation use ordinary
reads.

A commitment's received amount must fit the destination field's
currency precision. Dry run rejects values that would require rounding
before comparing fulfillment with active allocations.

Use canonical `YYYY-MM-DD` strings for date-only source fields. Optional
dates can be omitted, null, or empty. Historical timestamps use the
site-local format described above.

Legacy follow-ups recorded as Payment Refused or Other retain their
original outcome in native history. These labels are available for
historical imports only.

Legacy Superseded commitments import as Rescheduled, which keeps them
out of open commitments and expected cash. The private migration
record retains the original status and remarks. When supplied,
`commitment_datetime` sets the native creation time.

Reconciliation also checks the native commitment state and due date
against the source. A reopened or rescheduled commitment can appear
under `different_commitments` even when financial totals agree.

An allocation's optional `reference_invoice` must map to a readable
Sales Invoice for the same company and customer. The migration record
retains this reference for audit.

Pending Approval, Approved, Rejected, and Expired legacy agreements
import as stopped schedules. The original status and any status reason
remain in migration audit. Only Active legacy agreements are eligible
for continued generation within the imported window.

On Hold, Settled, and Excluded source accounts retain their status and
next follow-up date in migration audit. Their source date does not
become a pending native reminder. Native queue eligibility still uses
current native company settings and receivables.

Native reminder generation applies the current customer, customer-group,
and internal-customer exclusions, including exclusions imported from the
legacy settings.

Automatic installment generation uses the same exclusion rules as
scheduled reminders. It skips excluded customers before selecting its
batch and rechecks eligibility before generating commitments.

An agreement for an On Hold, Settled, or Excluded source account imports
as stopped even if the agreement itself was Active. Later batches use
the original account status recorded in migration audit.

For new account mappings, later child batches verify both the company
and the original mapped customer before using the native account.

Historical reversals and replayed allocations require a submitted or
cancelled receipt in the commitment currency. A reversal reason must
contain text. New active allocations still use native receipt capacity
validation.

Replay reports different errors for changed source rows, missing
targets, and unexpected target types. It rejects a batch if multiple
source rows point to the same native record.

The reconciliation report returns `mapped_records` counts by section.
It verifies that each supplied row still has a matching import record
and native target. Field-level comparisons cover commitments and
allocations.

If apply reports a database deadlock, discard the console transaction
with `frappe.db.rollback()`. Retry the same export only from a clean
transaction, using the existing source identifier.

Omit `frequency_interval` or use null to default to one. An explicit
interval must be a positive integer within the supported recurrence.

The legacy default holiday policy, `Skip`, is accepted when the
excluded holiday list is empty. Explicit holidays and weekday
exceptions still require normalization.

Schedule audit retains supplied request, decision, and activation
actors and timestamps. Rejected schedules use the legacy decision
reason as the native stop reason when no status reason was provided.

Monthly agreements can retain a multi-month interval. Synchronize the
native schedule schema before import. Forecasts and generation use the
same month-end anchor, and the schedule list shows the imported interval.

Reconciliation verifies that the mapped schedule belongs to the same
recovery account as the commitment, including schedules imported in
an earlier batch. For recurring commitments, it compares the original
scheduled occurrence date independently of the promised due date.

Reconciliation also verifies the recurring commitment's native
schedule link, including when the schedule came from an earlier batch.

Replay checks each mapped child against its native account and, when
the source specifies one, its native commitment or schedule. Repair a
mapping discrepancy before applying a batch that depends on it.

New schedule mappings retain the source generation cursor. Later
batches use that cursor to validate historical installments even if
native generation has advanced.

New commitment mappings record the resolved currency. If an export
omitted currency, replay and reconciliation use that recorded currency.
Older mappings without the value fall back to the company default.

Use `commitment_difference_fields` to see which checks differ for each
commitment in `different_commitments`. The `received` and `matched`
entries refer to recorded fulfillment and active allocation totals.

The `unlisted_active_allocations` and `unlisted_reversed_allocations` lists
identify native allocations attached to reviewed commitments that have no matching row
in this manifest. Reconciliation rejects allocations attached to a different recovery
account from their commitment. The report uses the same allocation
rows for the inventory and currency totals. Review unlisted
allocations as possible omitted history or later
native activity. For allocations already reversed in the source, reconciliation also
compares the reversal actor, timestamp, and reason.

Commitment reconciliation compares the normalized purpose and the mapped Sales Invoice
link. A changed or removed link is reported as `sales_invoice`.

The report lists active allocation totals in unexpected currencies under
`allocation_currency_mismatches`. These amounts are excluded from the
commitment's active allocation total and require review.

Use source record names for account, schedule, follow-up, and
commitment references. Malformed reference types are rejected before
record lookup.

All source row values must be valid JSON with finite numbers. Use decimal
strings for monetary values when exact decimal representation matters.

Destination customer, invoice, and actor references must be record
names. The importer rejects query objects and lists as references.

Commitment reconciliation checks the native account against the source
account mapping, including mappings created by earlier batches.

Reconciliation checks the company on mapped settings, targets, and
accounts. Mapped accounts must also retain the source customer.

Reconciliation verifies native account links and company and customer
scope for schedules, follow-ups, assignments, and forecast snapshots.

Mapped collection targets must retain their original scope and mapped
officer or customer during reconciliation.

For newly planned rows, dry run includes mapped status, option, and
recurrence fields where applicable, plus the source account reference
for child records. Review those values before apply.

Include both the source promise and its linked follow-up in reconciliation.
The manifest must include each referenced follow-up and may link it
to only one promise. The report
requires that the native follow-up still link to the same promise
and account.

To apply only the reviewed export, call
`import_legacy_export(manifest, apply=True, expected_fingerprint=plan["manifest_fingerprint"])`.
A mismatch rejects the export before database lookup. Apply still
validates current database state.

Reconciliation returns the same manifest fingerprint and accepts the
optional `expected_fingerprint` argument. Use it to tie dry-run, apply,
and reconciliation reports to one reviewed export.

If the batch exceeds a submitted receipt's remaining capacity, apply
reports the mapped Payment Entry before writing migration records.

Use valid UTF-8 JSON for the export. If parsing or fingerprinting fails,
correct the export before reviewing or applying the batch.

Supply account priority, target scope, and target status as plain JSON strings.
Omit account priority or use an empty string to select Normal.

Account status defaults to Active for omitted, null, or empty values.
Supply an explicit legacy status as a JSON string. The same rule applies
when a later batch references a previously imported account.

The minimum balance accepts a decimal number or decimal string. An omitted,
null, or empty value defaults to zero. Other JSON types produce a validation error.

If a commitment occurrence exceeds the supported calendar, review the
mapped schedule dates and legacy installment number before retrying.
