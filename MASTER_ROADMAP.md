# Unified Business Workspace roadmap

Follow OWNER_SCOPE.md sequentially. Phases 1–8 are synchronized. Phase 9 migration and release verification are underway.
The owner-approved continuation policy in OWNER_SCOPE.md governs verification deferrals.

| Phase | Deliverables | Status |
|---|---|---|
| 1 | Repository/source audit, isolated branch/worktree, owner scope, feature matrix, existing behavior/test/compatibility baseline, persistent worker | Complete — practical baseline; pending verification registered |
| 2 | Modern shared shell, module registry/sidebar/navigation, permissions, design system, responsive and theme integration | Complete — deferred integration checks registered |
| 3 | Preserve/reorganize Sales, Payments, Purchase, Barcode, Cash & Shift, Dashboard, Reports; shared transaction management | Complete — source milestone synchronized. Deferred checks remain registered |
| 4 | Native recovery schema/APIs/accounts/follow-ups/commitments/recurrence/status/matching/reversals/settings/permissions | Complete — source milestone synchronized. Isolated checks remain registered |
| 5 | Operational Recovery Center, queues/detail/inline follow-up/promises/payments/ledger/history/reminders/Save & Next | Complete — source milestone synchronized. Isolated checks remain registered |
| 6 | Advanced assignments, targets/performance, forecasting/snapshots, optional automation and reports | Complete — source milestone synchronized. Isolated checks remain registered |
| 7 | Inventory/Parties workspaces and missing approved purchase/inventory workflows | Complete — source milestone synchronized. Isolated checks remain registered |
| 8 | Search/keyboard/quick actions/favorites/recent/drafts; measured performance and responsive improvements | Complete — source milestone synchronized. Isolated checks remain registered |
| 9 | Optional legacy migration, isolated regression/security/accounting/offline tests, v15/v16 verification, final documentation/release readiness | In progress — isolated acceptance pending |

A completed phase requires working backend/UI, authorization, focused functional and regression
available checks, no unresolved critical functional defects, accurate applicable docs, commit and verified remote synchronization,
updated private handover and identified next task. No approval pause between approved phases.
Use FEATURE_MATRIX.md for evidence and docs/PENDING_VERIFICATION.md for deferred checks.
Phase milestones may close with explicitly recorded infrastructure-dependent verification pending
under the owner policy; never represent those checks as passed. Required final validation remains
in Phase 9. Target v16 first; do not install v15 now or block development on its absence.
