# POS Awesome Unified Business Workspace — owner scope

Approved 2026-12-07. Powerful backend, simple frontend, minimum clicks, maximum productivity.

## Authority and boundaries
Develop only `unified-business-workspace`, based on verified approved source commit
`f2f005433fe66d5e81236d5b6d00bea8c29957eb`. Preserve every existing branch and modification.
Use the isolated worktree; never switch the installed checkout. Commit and synchronize each
completed phase to the approved branch; never merge, force-push, rewrite history, tag or deploy.
Continue sequential approved phases without further owner approval. Ask only for genuine
blockers, required credentials, business-critical ambiguity or work outside this scope.

Preserve POS Awesome identity, `posawesome` package, existing branding and compatibility.
Do not add AI-tool branding to application, feature names, branch names, commits or release docs.
Existing historical branch names and instruction filenames remain unchanged.
Read AGENTS.md, CLAUDE.md and mandatory architecture/contracts/workflow/testing documents
before changes. Preserve linked behavior and single sources of truth. Avoid duplicated plans.

## Product contract
One standalone Frappe app on ERPNext/Frappe 15 and 16. ERPNext/Frappe v16 is the primary
development and runtime compatibility target; preserve v15 compatibility where applicable. Native recovery owns its DocTypes,
APIs, settings, permissions, jobs, interface, reports and migration; no runtime dependency on
Payment Recovery. ERPNext remains authoritative for accounting, balances, stock and documents.
Do not post accounting entries during operational commitment matching.
Use existing Vue 3, Vuetify, Router, Pinia, shared services and printing/offline infrastructure.
No new frontend framework, parallel accounting, unrelated projects or unnecessary dependencies.

## Modules and functional scope
- Dashboard: actionable authorized totals and filtered drill-down for today's sales/receipts/
  outgoing payments, outstanding/payables, commitments, overdue promises/follow-ups,
  pending sales/purchase orders, low stock, drafts and sync issues. Reuse dashboard services.
- Sales: preserve new sale, standard POS, counter grid, invoices/orders/quotations, returns,
  exchange, drafts, printing/sharing, authorized correction, customer creation/selection,
  credit sales, pricing/discount/tenders. Add unified management, fast customer/invoice
  search, item sales history, quick previews, contextual receipts, delivery/dispatch,
  pending deliveries and supported document conversions.
- Payments: receive/make/customer/supplier/employee payments, history, reconciliation,
  automatic/manual allocation, unallocated funds, statements, receipts/sharing and authorized
  cancellation/correction. Primary workflow: party → amount/method → submit. Reuse existing
  creation, allocation, reconciliation, duplicate prevention and print services.
- Purchase: new purchase, orders/receipts/invoices/returns, pending orders, goods receiving,
  history, supplier history, last rate and supplier comparison. Item selection shows previous
  rate/supplier/date, stock and pending quantity. Use authorized ERPNext APIs/validations.
- Inventory: warehouse stock/search, authorized creation/edit, transfers/adjustments, ledger,
  low stock/reorder, prices, batches/serials/expiry, sales/purchase history. Reuse catalog,
  barcode, prices and stock validation; enforce adjustment permissions.
- Barcode: lookup/generation/item/UOM barcodes; single/bulk/from-receipt labels; templates,
  sizes, prices, scale codes, scanning, queues/history; preserve QZ Tray/browser/raw formats.
- Parties: customer/supplier directories, create/edit/contact/address, balances/credit limits,
  histories/statements/outstanding/recovery, call/WhatsApp, shared quick party detail panel.
- Cash & Shift: open/close/overview/reconciliation/expense/deposit/history/cashier summaries
  and authorized reversal. Preserve accounting. Non-cashier roles need no billing shift;
  enforce configured financial transaction shift policies.
- Reports: sales, salesperson, profit, payments, outstanding/payables, stock, purchase,
  recovery/commitment/officer performance, collection forecast, cash movement and shifts.
  Apply company/profile/role scope, filters, drill-down and authorized exports.
- Settings: configurable module visibility and operational/advanced settings. Feature
  availability and activation are separate. Backend authorization is mandatory.

## Native Payment Recovery
Recovery Center is one screen: customer queue and right detail/actions panel. Show outstanding,
expected/received today, overdue commitments, due follow-ups; search/officer/group/status/
priority/date filters. Queues: My Recovery, Due Today, Overdue, Broken Promises, Follow-up Due,
Upcoming, No Commitment, All Customers. Selection updates panel without page navigation.
Panel: current/overdue balances, credit limit, contact, last payment/follow-up, commitments,
next date, officer, status/activity. Inline follow-up, promise, receive, reschedule, reminder,
ledger/invoices/history, recurring commitment, dispute, Save & Next.
Configurable follow-up outcomes: promised, reminded, no answer, unavailable, confirmation
pending, dispute, more time, completed. Show only applicable next date/remarks/amount/date.
One-time/daily/weekly/monthly/custom recurring commitments, multiple separate obligations,
partial fulfillment, reschedule/cancel, history and revisions. Explicit purpose allocations
must keep a daily PKR 25,000 obligation separate from a special PKR 200,000 obligation.
Deterministic upcoming/due/partial/completed/broken/partial-overdue/rescheduled/cancelled/
disputed/review statuses. Handle payment reversal/cancellation/amendment, duplicates,
concurrency, excess promises and outstanding reconciliation with complete audit history.
Match eligible submitted ERPNext receipts with explicit or configured unambiguous rules;
partial/multiple allocations, capacity checks, idempotency, reversals/recalculation, audit
and ambiguity review. Never create accounting receipts merely to match commitments.
Discover eligible customers with minimum balance, exclusions, employee/internal party filters,
priority, intervals, assignment/preferences and activation, without duplicating customer data.
English/Urdu templates: normal/due/broken/strict reminders, statement, confirmation,
acknowledgment and recurring shortfall. Dynamic permitted values; preview/copy/open WhatsApp.
External automatic sending is optional, separately authorized, disabled by default; never send
real messages in testing.
Advanced approved features must be implemented: officer/assignment history; company/officer/
customer targets and achievements; performance; cash flow/committed/recurring forecasts;
optional behavioral forecast; snapshots; excess promises/reconciliation; configurable optional
reminders, automation and scheduled jobs. Advanced activation stays off until configured.
Settings cover enablement, eligibility/exclusions, priority/intervals, matching/recurrence,
reminders/assignments/targets/forecasting/automation. Basic manual operation needs simple defaults.
Use minimal normalized native DocTypes (settings/accounts/follow-ups/commitments/schedules/
allocations/assignments/targets/forecasts as justified), permissions and indexes.

## Shell, design and productivity
Collapsible expandable navy desktop sidebar with icon rail, persistent preferences, active
module/page, responsive mobile/tablet, consistent header/context, search, quick create,
notifications, connectivity/sync, user menu, role home, favorites/recent, light/dark themes,
keyboard navigation and persistent module drafts. Preserve existing billing layouts/shortcuts.
Compact typography, blue actions, green success/red critical, neutral surfaces, 34–40px rows,
6–8px radii, outline icons, sticky headers, inline editing, detail drawers/previews, density
options and minimal motion. Reuse palette/theme tokens; avoid oversized cards and whitespace.
Shared command/record search, configurable conflict-safe shortcuts, saved filters, previews,
inline actions, Save & Next, scoped recent/favorites/drafts and efficient context/navigation.
Lazy routes, debounce, server pagination, virtual scrolling where useful, efficient indexed
queries, permission-safe caching, batched requests. Preserve offline queues/catalog/idempotent
replay. Recovery writes online-only unless explicitly safely designed and tested. Never mark an
unverified offline payment submitted. Measure relevant baseline and changed performance.
Support Cashier, Salesperson, Recovery Officer, Accounts/Purchase/Store users, Manager/Admin.
Module visibility uses profile/app/roles/company scope; recovery-only access works independently.
Backend validates company, party, document, profile and transaction access; preserve PIN controls.

## Migration and acceptance
Optional legacy migration covers settings/accounts/follow-ups/commitments/schedules/allocations/
assignments/targets/forecasts/audit. Dry-run mapping, duplicate prevention, company/reference
validation, idempotency, reports/errors, reconciliation, safe transactions, documented rollback.
No production migration or automatic old-app uninstall. Verify final app without old app installed.
Nine phases and completion gates are in MASTER_ROADMAP.md and ACCEPTANCE_CRITERIA.md.
No mock/placeholder completion, skipped advanced features, invented phases, repeated audits or
excessive synthetic testing. Backlog unrelated non-blocking findings and proceed with implementation.
Update applicable README/changelog/install/config/user/architecture/API/security/automation/test/
troubleshooting/limitations/roadmap/feature/migration docs accurately at each phase.
Final release readiness report lists features, evidence, missing compatibility verification,
limitations, migration/deployment instructions, final commit and remote branch. Stop continuation
only on fully verified completion or genuine blocker; no automatic merge or production deployment.

## Operational safety and continuation
Production remains operational: no live assets/config/database/stock/payroll/customer balances/
messages, installed versions, Nginx/Supervisor/Redis changes or service restarts. Never reset,
stash, clean, overwrite or discard existing changes. Payment Recovery source is read-only and
its suspended workers remain stopped. Inspect reuse licensing and preserve required notices.
Use synthetic isolated test data and test environments; reuse suitable verified isolation rather
than rebuilding expensive environments. Never run bench migrations/builds in installed production.
Private checkpoints/logs/state/scripts belong only in the approved checkpoint directory and must
not reach GitHub. No secrets, tokens, production configuration or customer data in commits/logs.
One detached TMUX worker, lock, atomic state, graceful stop/resume/status, safe checkpoints,
normal account access and supported CLI continuation. No unrestricted sandbox or account rotation.
Rate limits: retain actual error/exit, parse service reset/retry with timezone/relative durations,
wait reset + buffer; conservative bounded backoff if ambiguous, no early polling. Network errors
use exponential backoff; authentication/permanent permissions/configuration/repeated unknown
errors block with actionable record. Optional reboot startup provided but not enabled.
Resume reads owner scope, handover, roadmap, actual source/status and verified phase; continue
incomplete approved work. Actual code/tests/Git outrank stale handover. Stop at acceptance.

## Development continuation policy — owner directive 2026-12-08

Actual working business functionality takes priority over nonessential testing infrastructure.
Distinguish implementation dependencies and current functional/security defects from missing
integration evidence, non-blocking infrastructure and final release acceptance requirements.
Do not stop the entire project for verification gaps. Continue every independently actionable
approved task. Missing infrastructure blocks only the tasks that actually require it. Resolve
genuine feature blockers; do not invent additional phase gates or prioritize infrastructure
engineering over product delivery. Avoid excessive synthetic tests and repeated environment audits.

Maintain [the pending verification register](docs/PENDING_VERIFICATION.md). Record unavailable
checks as PENDING or NOT RUN, never passed. Do not delete checks or abandon compatibility.
Infrastructure-dependent validation moves to the relevant later phase and remains mandatory
before a production-ready release. No final readiness claim while mandatory checks are incomplete.

Close the practical Phase 1 source-audit/development-baseline milestone using recorded successful
build, TypeScript, ESLint, CSS audit, asset/backend evidence and focused fixture verification.
The full corrected frontend-suite rerun and isolated browser/database checks remain pending.
Advance immediately to Phase 2 after committing and verifying remote synchronization.

Installed ERPNext/Frappe v16 source, APIs and dependencies may be inspected read-only for safe
site-independent checks. Reuse suitable existing isolated v16 environments when needed. Never
use production databases, services, records or writable installed app directories as test targets.
Do not install v15 at this stage or unnecessarily create another complete v16 environment.
Record v15 runtime testing pending until the final compatibility stage; its absence is not a
source-development blocker. All accounting, permissions, security, stock, production isolation,
branding, native standalone recovery requirements and approved features remain unchanged.

A worker may stop only when no authorized actionable work remains, a genuine security/permission
barrier prevents further work, a required implementation dependency is unavailable, owner
intervention is genuinely necessary, or final acceptance is complete. A missing integration
runtime/browser by itself is not such a barrier. Keep the existing restricted execution,
single-worker lock, safe Git synchronization, graceful stopping and automatic rate-limit retry.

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
