# Unified workspace acceptance criteria

OWNER_SCOPE.md is the functional contract; MASTER_ROADMAP.md defines sequence.

Every phase needs implemented backend and UI, server authorization, relevant functional/regression
available checks, no critical functional defect, accurate docs, committed development branch, verified remote head,
private handover with evidence and next approved work. Documentation/mock UI alone never passes.
Apply the OWNER_SCOPE.md continuation policy: infrastructure-dependent checks may be deferred
in docs/PENDING_VERIFICATION.md without blocking independent implementation. The practical
Phase 1 baseline is accepted with those explicit gaps. No additional phase gates are authorized.

Final release requires all eleven modules, preserved existing POS/counter/pricing/UOM/customer/
profile/warehouse/tax/stock/payments/shift/print/QZ/report behavior, native recovery without the
old app, operational single-screen Center, accurate partial/multiple/purpose allocations and
cancel/amend/reverse/concurrent/idempotent handling, recurrence and separate obligations,
configurable advanced targets/forecasting/automation, authorized company/profile/party access,
accounting/stock integrity and safe existing offline sync. Recovery writes default online-only.

Measure navigation/search/queue loading and relevant baseline/change performance. Validate
migration dry-run/idempotency/reference/company/rollback/reconciliation using synthetic data.
Use installed v16 source/contracts and safe existing dependencies as the primary development
target. Use isolated v16 data/runtime only for database checks. Do not install v15 now; preserve
backward compatibility and require its runtime verification at the final compatibility stage.
Verify ERPNext/Frappe 15 and 16 in isolated environments before final readiness; explicitly record
unperformed tests and never claim them passed. No production migration/real transaction/messages.

Final report includes feature matrix evidence, exact checks/results and limitations, migration and
deployment instructions, final local/remote commit, security/accounting/offline review and readiness.
No unresolved critical defects. Completion stops worker. Release review/merge/deployment remain owner actions.

Every mandatory row in docs/PENDING_VERIFICATION.md must be resolved with actual evidence
before Phase 9 completion or a production-ready release claim. PENDING/NOT RUN/FAILED entries
are not passes. Missing browser or second-runtime infrastructure never blocks unrelated work.
