# AGENTS.md

## Project Rule

This repository contains deeply linked ERPNext / Frappe / POS Awesome features.

No feature should be changed as an isolated patch.

Before making any code change, Codex must read and follow:

1. `docs/ARCHITECTURE.md`
2. `docs/FEATURE_CONTRACTS.md`
3. `docs/CODEX_WORKFLOW.md`
4. `docs/TESTING_AND_VERIFICATION.md`

If any of these files are missing, Codex must report that first before coding.

---

## Mandatory Working Method

Before editing files:

1. Understand the requested bug or feature.
2. Identify all linked modules affected by the change.
3. Read the current implementation before modifying it.
4. Find the single source of truth for the logic.
5. Avoid local one-file patches when the logic is shared.
6. Align frontend, backend, cache, sync, print, and reports where relevant.
7. Preserve existing ERPNext / POS Awesome behavior unless the task explicitly asks to change it.
8. After coding, explain:
   - Files changed
   - Why each file changed
   - Linked features affected
   - What was verified
   - Remaining risks
   - Suggested commit message

---

## Linked Feature Rule

When changing any POS feature, always check impact on:

- Item search
- Cart item row
- Pricing rules
- Discount percentage
- Discount amount
- UOM conversion
- Customer price list
- POS Profile configuration
- POS Profile price list
- POS Profile warehouse
- POS Profile payment methods
- POS Profile tax settings
- POS Profile print settings
- Stock validation
- Cart totals
- Payment screen
- Sales Invoice payload
- Backend API methods
- Offline IndexedDB/cache
- Sync logic
- Print format
- QZ Tray receipt
- Reports/dashboards

Never fix only the visible screen if the same logic is used elsewhere.

---

## POS Profile Configuration Rule

POS Profile is a central configuration source for POS behavior.

Before changing any POS feature, Codex must check whether the requested change depends on POS Profile settings.

Always consider POS Profile impact on:

- Company
- Warehouse
- Customer
- Price List
- Currency
- Taxes and Charges
- Payment Methods
- Stock validation
- Item filters
- Customer filters
- Sales Invoice defaults
- Print format
- Offline cache loading
- Opening and closing flows
- Any custom POS Profile fields

Do not hardcode behavior that should come from POS Profile.

Do not change pricing, stock, payment, printing, offline cache, or invoice payload logic without checking whether POS Profile controls that behavior.

---

## Single Source of Truth Rule

Business logic must not be duplicated across multiple components.

Prefer shared services, composables, utilities, or stores for:

- Price calculation
- Discount calculation
- UOM conversion
- Tax calculation
- Cart totals
- Customer price list resolution
- Stock validation
- Invoice payload preparation
- Offline sync transformation

If duplicated logic exists, refactor it carefully instead of adding another copy.

---

## Code Quality Rules

- Keep changes minimal only when minimal is correct.
- Full refactoring is allowed when required for correctness and long-term maintainability.
- Do not add new dependencies unless necessary.
- Do not remove existing behavior without explaining why.
- Do not silently ignore errors.
- Add safe fallbacks for offline/cache data.
- Avoid breaking existing POS flows.

---

## Done Definition

A task is complete only when:

1. The requested issue is fixed.
2. Linked features are checked.
3. Existing behavior is not broken.
4. Build/lint/test commands are run where available.
5. Risks are documented.


## Unified Business Workspace development

For this approved project, read OWNER_SCOPE.md, MASTER_ROADMAP.md, FEATURE_MATRIX.md,
UI_DESIGN_SYSTEM.md, ACCEPTANCE_CRITERIA.md and DEVELOPMENT_RULES.md.
Follow the approved scope and phase gates. Production and Payment Recovery are read-only.
Historical deployment commands in CLAUDE.md do not authorize production changes.

Apply the 2026-12-08 continuation policy in OWNER_SCOPE.md. Non-blocking integration or browser
verification gaps must not stop independently actionable product work. Maintain
`docs/PENDING_VERIFICATION.md`; PENDING/NOT RUN never means passed. Final production readiness
still requires mandatory verification. ERPNext/Frappe v16 is the primary development target;
read installed source/dependencies safely without production writes. Preserve v15 compatibility
and defer its runtime tests to final compatibility validation; do not install v15 now.

Resource protection is mandatory after restarts: read the 2026-12-08 resource policy in
OWNER_SCOPE.md and DEVELOPMENT_RULES.md before executing any check. Use the private heavy-task
guard, one test worker, 384 MiB Node heap, and the verified aggregate development cgroup.
Full builds/regression/typechecks are deferred to isolated external CI; continue safe source work.
