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
