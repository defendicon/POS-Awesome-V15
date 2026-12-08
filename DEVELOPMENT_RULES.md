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

## Resource protection — owner directive 2026-12-08

Production availability takes priority. Preserve completed phases 1/2, all unfinished Phase 3
files, historical checkpoints and Git history. Do not repeat storage cleanup or install another
ERPNext environment. Continue the existing roadmap from actual source; v16 first, v15 compatible.

Start development only through the private workerctl/launch-worker. The dedicated user systemd
service must enforce CPUQuota=40%, Nice=15, IOSchedulingClass=idle, MemoryHigh=650M,
MemoryMax=750M, MemorySwapMax=64M, TasksMax=96, KillMode=control-group, OOMPolicy=stop and
Restart=no on the supervisor and ALL descendants. A verified cgroup is required; nice alone is
insufficient. Do not bypass controls or weaken the existing restricted sandbox/permissions.
The 650–750 MiB aggregate budget is provisional: measure feasibility and production headroom;
never increase it automatically. No Node heap above 384 MiB on this VPS; remove active 2560 MiB
or higher overrides. Historical logs remain evidence and must not be rewritten.

Before heavy work require >=500 MiB available RAM, >=2 GiB disk, low memory/I/O pressure and
low swap activity. Supervisor monitors RAM/PSI/load/swap/disk every five seconds during turns;
resource pressure suspends scheduling and stops an unsafe turn while preserving source.
OOM/kill/abort or pressure failures latch a private resource hold; no immediate retry loops.
Inspect evidence and headroom before explicitly acknowledging it. Acknowledgment grants no
permission to increase limits. Maintain persisted provider reset+buffer waits, retry backoff,
normal account access, single-worker locking, live logs and supervisor-only Git checkpoints.
Status must reconcile stale PIDs/dead TMUX panes using host process identity, lock and unit state.
Do not infer liveness from a numeric PID or live pane alone. Do not spawn parallel workers/agents.

Run EVERY build, lint, typecheck and test command through the shared private heavy-task guard:
`python3 /home/pleskinovox/private-checkpoints/posawesome-unified/resource_guard.py heavy COMMAND ...`
It serializes checks and rejects unsafe headroom or heavy full checks (exit 75 means DEFERRED,
never passed). No background checks, parallel shell jobs, nested test runners or heap/worker
flag overrides. Vitest and Playwright configurations enforce one test worker, no parallel files.
Use focused tests during implementation. Full builds, full regression, whole-project lint and
TypeScript checks are deferred to an isolated external environment on this VPS budget; record
this accurately in docs/PENDING_VERIFICATION.md. Do not install missing browsers/dependencies
or repeatedly retry memory-heavy commands. Consolidate full regression at milestones externally.
Continue independent business source implementation when dependent verification is deferred.
Never terminate, restart or modify production ERPNext, Frappe, MariaDB, Redis, Nginx or workers.

Measured pressure behavior: transient swap/load/PSI suspends heavy checks while safe source work continues inside the hard cgroup budget. Two consecutive five-second samples below 500 MiB RAM or severe PSI stop the turn; below 350 MiB RAM or 1 GiB disk stops immediately. OOM and kill/abort latch without retry. The first protected resume peaked at 429.4 MiB, with no reported OOM; a swap spike triggered the former overly conservative trip before this correction.
