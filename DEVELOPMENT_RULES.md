# Unified workspace development rules

Read OWNER_SCOPE.md, AGENTS.md, CLAUDE.md and the four required architecture/contracts/workflow/
testing documents. Owner scope takes precedence over generic production commands in historical
instructions. Retain useful rules. No duplicated business logic or isolated screen-only fixes.

Only approved isolated worktree/branch may change. Installed POS Awesome and separate Payment
Recovery are read-only references. Never restart their services/workers or operate production.
Use supported ERPNext APIs; preserve POS Profile control and cashier authorization. Reuse shared
pricing, discount, tax, UOM, stock, payload, offline, payment and print services. No runtime recovery
app import. Retain licensing notices for reused reference code; do not copy private records/config.

Follow nine phases without new approval gates. Implement working features before polishing docs.
Audit unchanged features once, backlog unrelated non-blockers, resolve phase blockers and proceed.
Advanced features must exist but default inactive until configured. Hiding navigation is no security.

Run available appropriate checks and record exact evidence, failures and missing integration.
Build only inside isolation. Never symlink development assets/dependencies to writable production.
Check diffs, formatting, secrets, branch and remote before a phase commit/push. Never overwrite
existing work or rewrite history. No generated private state or credentials in tracked files.

The background worker cannot write shared production Git metadata. It submits a structured phase
checkpoint to its private supervisor, which alone performs branch-restricted commit/push/verification.
Private ACTIVE_HANDOVER/PROGRESS/TEST_RESULTS/BLOCKERS and atomic worker state support resumption.
At each resumed turn verify actual source/status rather than trusting a previous completion claim.


Apply OWNER_SCOPE.md's development continuation policy and maintain docs/PENDING_VERIFICATION.md.
Continue approved implementation despite non-blocking verification gaps. Infrastructure blocks
only dependent tasks; resolve actual functional/security blockers without inventing phase gates.
Never claim unavailable tests passed or final readiness with mandatory validation outstanding.
Primary target is installed v16 source/contracts and safe site-independent dependencies; inspect
read-only and reuse suitable isolated v16 testing only when needed. Preserve v15 compatibility,
record its runtime verification pending for the final stage and do not install v15 now.
Do not spend development cycles rebuilding environments or repeating successful baseline checks.
