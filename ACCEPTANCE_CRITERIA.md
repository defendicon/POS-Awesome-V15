# Unified workspace acceptance criteria

OWNER_SCOPE.md is the functional contract; MASTER_ROADMAP.md defines sequence.

Every phase needs implemented backend and UI, server authorization, relevant functional/regression
checks, no critical defect, accurate docs, committed development branch, verified remote head,
private handover with evidence and next approved work. Documentation/mock UI alone never passes.

Final release requires all eleven modules, preserved existing POS/counter/pricing/UOM/customer/
profile/warehouse/tax/stock/payments/shift/print/QZ/report behavior, native recovery without the
old app, operational single-screen Center, accurate partial/multiple/purpose allocations and
cancel/amend/reverse/concurrent/idempotent handling, recurrence and separate obligations,
configurable advanced targets/forecasting/automation, authorized company/profile/party access,
accounting/stock integrity and safe existing offline sync. Recovery writes default online-only.

Measure navigation/search/queue loading and relevant baseline/change performance. Validate
migration dry-run/idempotency/reference/company/rollback/reconciliation using synthetic data.
Verify ERPNext/Frappe 15 and 16 in isolated environments to available extent; explicitly record
unperformed tests and never claim them passed. No production migration/real transaction/messages.

Final report includes feature matrix evidence, exact checks/results and limitations, migration and
deployment instructions, final local/remote commit, security/accounting/offline review and readiness.
No unresolved critical defects. Completion stops worker. Release review/merge/deployment remain owner actions.
