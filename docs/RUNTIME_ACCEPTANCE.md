# Native Recovery runtime acceptance

The verified starting point is `18964dce`. All six existing workflows passed;
the owner reports 1,385 frontend tests, 87 Recovery/migration regressions and
162 backend tests per ERPNext version, plus real network-isolated offline
startup/reload. These remain baseline evidence, not proof of real accounting
and Recovery lifecycle integration.

`.github/workflows/runtime-acceptance.yml` creates disposable GitHub-hosted
MariaDB/Redis/Frappe/ERPNext environments, running v16 before v15. It installs
POS Awesome without the separate `payment_recovery` app and invokes
`posawesome.posawesome.integration.runtime_acceptance.run` using `bench execute`.
The runner refuses to proceed without GitHub Actions, the explicit acceptance
environment flag and the dedicated `runtime-acceptance.localhost` site name.
No production URL, database, secret, installed app directory or service is used.

The suite uses real application APIs, Frappe permissions and database records.
Synthetic companies, users, customers, service items and native chart-of-account
records support normal Sales Invoice and Payment Entry insert/submit/cancel.
Recovery requires no POS Profile or billing shift; existing POS Profile pricing,
stock, tax, tender, printing and offline services are unchanged.

| Scenario | Database evidence checked |
|---|---|
| Installation | Eleven DocTypes; role; denied generic officer permissions; actual indexes/unique indexes; disabled defaults; hook and Scheduled Job Type registration; standalone dependency |
| Business workflow | Company/customer enrollment uniqueness; exclusions and disabled customers; company/officer denial; linked promised follow-up and persisted dates, amounts, status/history |
| Accounting | Native submitted invoice and partial/full receipts; real outstanding; split/duplicate/capacity guards; unchanged accounting rows during Recovery matching; normal cancellation by accounting user with Recovery disabled automatically reverses matches |
| Recurrence/automation | Daily/weekly/custom dates; month-end anchoring; persisted cursor and replay; disabled jobs produce nothing; synthetic-company opt-in generation/reminders and duplicate prevention; unchanged ledgers |
| Assignment/reporting | Reassignment audit; immutable original officer attribution; target achievement; persisted committed/overdue amounts; future recurring projections without double count; snapshots/replay; restricted officer reads |
| Migration | Representative version 1 export across all nine sections; dry run without Recovery writes; mappings and historical actor/time; apply/replay/reconciliation; invalid changed export rejected; MariaDB rejection after initial inserts rolls back the batch savepoint; activation remains off; unchanged accounting |

Each matrix job uploads `runtime-acceptance-version-*` evidence containing test
output, installed app versions and a JSON result tied to the candidate SHA.
Errors, failures and skips prevent success. GitHub installation errors also fail
the job; absent result files are not passes. This suite does not claim browser,
printer/hardware or broader workspace/stock acceptance; those remain in
`PENDING_VERIFICATION.md`.

Initial execution at `ec2715d8` installed v16 successfully but all six scenarios
failed during company fixture creation: Setup Wizard's standard Warehouse Type
`Transit` was absent. No Recovery business assertion passed. The remaining v15
job was cancelled after identifying this shared prerequisite. The suite now calls
ERPNext's standard setup-fixture initializer before creating synthetic companies.
The next run at `4d218d5c` installed both versions and initialized the standard
records, then correctly rejected root/group Customer Group fixtures. The suite
now creates synthetic leaf Customer Group/Territory records and uses the standard
Services Item Group. The v16 run at `b46ca762` then rejected the reserved
`.invalid` user email domain; fixtures now use `example.com` with welcome mail
disabled. No business acceptance is claimed from these setup failures.
At `1e49520e`, v16 passed enrollment/follow-up/isolation and recurrence/automation.
Invoice scenarios stopped on Item creation permission in the manager fixture;
the fixture now explicitly includes Item Manager. Installation checks exposed
Frappe's automatic System Manager grants on empty DocType permission tables.
The shared Recovery permission module now removes those grants on install/migrate
and blocks generic resource/query access for all eleven types. The runtime suite
checks denial for both officers and managers, alongside authorized service calls.
At `6dd0c3fe`, installation/permission checks, enrollment/isolation and recurrence
passed on v16. Invoice-dependent scenarios required explicit selling-price-list
fields; fixtures now create a USD price list and use native missing-value
preparation. The permission hooks now raise before Frappe's later DocShare
fallback, with a runtime test for a combined custom grant and explicit share.
At `03e12d54`, the hardened permission, enrollment and recurrence scenarios passed.
Native invoices and receipts submitted, exposing v16's rejection of SQL aggregate
strings in permission-aware queries. Recovery balances, remaining commitments,
queue receipt metrics and target totals now share a v15/v16 aggregate-field helper.
The migration fixture also now supplies its required historical allocation reason.
At `e72c661c`, five of six v16 scenarios passed, including native accounting,
cancellation-hook reversal and assignment/forecast/report totals. Migration apply
and replay completed; the reconciliation assertion compared decimal strings
literally (`200` versus `200.0`). v15 produced the same five passes and assertion.
The test now compares decimal amounts by currency and creates its extra rollback
customer under the Administrator fixture session before returning to the manager.
Corrected isolated execution is PENDING. Local guarded syntax validation passed;
no local database tests or full baseline checks were run.
