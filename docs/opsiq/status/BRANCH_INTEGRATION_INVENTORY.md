# Branch integration inventory (2026-12-21)

Generated from git; no history rewritten. Base main `74232da08299563ee3f81b00117e4d17770ea554`; remote financial branch `6ba8530f2fbd39989f360d74a4b4ed2dcee8af50`. Proof-rejection and A-01 branches exist only locally.

## Dependency graph (verified by file overlap and trial merge)
- #752 (48 files vs main), proof-human-rejection (13), a01-diagnostic-credential (2): **zero overlapping files; pairwise trial merges are conflict-free**. No technical dependency between any two.
- The browser rejection journey (flow 61 extension) needs #752 (flow 61, seed, package controls) AND the proof branch (human rejection); it has **no dependency on A-01**.
- Separable inside #752 without losing evidence: evidence/inventory commits (docs, `SURFACE_INVENTORY.json`, generator) vs financial source+tests; see classification per commit below.

### claude/finance-assignment-source: local commits ahead of remote 6ba8530f2

- `96ad087330ead813ca9015c31737727720aa7cd0` tree `2337f43c063bcac23a3d872d945730a59c67439e` parent `6ba8530f2fbd39989f360d74a4b4ed2dcee8af50` — fix(financial): re-validate commitment, package total and finalizer inside the canonical completion transactio
  - M src/__tests__/owner-mode/financial-delegated-lifecycle.db.test.ts
  - M src/services/owner-mode/financial-execution-guard.service.ts
  - M src/services/owner-mode/financial-process-link.service.ts
  - classification: FINANCIAL-GOVERNANCE SOURCE+TESTS (core of #752)
- `c148c957f281e7c41d1f0f012c7faf987b01382d` tree `abbdb7bab700c054ae925026fe108c9a901cca23` parent `96ad087330ead813ca9015c31737727720aa7cd0` — docs(governance): PR #752 hostile-audit closure register, pre-pilot programme register, surface inventory gene
  - M docs/opsiq/status/MASTER_REMEDIATION_LEDGER.md
  - A docs/opsiq/status/SURFACE_INVENTORY.json
  - A scripts/inventory/generate-surface-inventory.mjs
  - classification: EVIDENCE/INVENTORY (separable without losing evidence)
- `71d009d25f7c69f2c0bd9f71d8179aa280b717e4` tree `96734f2424bec3fb109f9b87b0c5246cfd7ae322` parent `c148c957f281e7c41d1f0f012c7faf987b01382d` — fix(financial-closure): serialise every closure fact with its writers; real-PG concurrency + fault-injection t
  - M src/__tests__/owner-mode/financial-delegated-lifecycle.db.test.ts
  - A src/__tests__/test-helpers/financial-writer-child.ts
  - M src/services/execution/process-task-delegation.service.ts
  - M src/services/owner-mode/approval-resolution.service.ts
  - M src/services/owner-mode/financial-assignment-source.service.ts
  - M src/services/owner-mode/financial-execution-guard.service.ts
  - M src/services/owner-mode/financial-process-link.service.ts
  - M src/services/workspace/location.service.ts
  - classification: FINANCIAL-GOVERNANCE SOURCE+TESTS (core of #752)
- `1104a892fd1e255981846e2760eac3a557e53902` tree `bd915e3d43c4faa69bedfed8b9a52010c11f8243` parent `71d009d25f7c69f2c0bd9f71d8179aa280b717e4` — test(financial-closure): no owner exemption in independent verification (finance + budget delegated lifecycle)
  - M src/__tests__/owner-mode/financial-delegated-lifecycle.db.test.ts
  - classification: FINANCIAL-GOVERNANCE SOURCE+TESTS (core of #752)
- `4fa77009309a7e776c61cf1ea501bfca0e4d8b02` tree `d26a2f832ad1c32c7a32cad163fc1d94ea2d2fb8` parent `1104a892fd1e255981846e2760eac3a557e53902` — fix(approval-resolution): read the source action id with a raw statement in makeDecision; type the test child
  - M src/__tests__/test-helpers/financial-writer-child.ts
  - M src/services/owner-mode/approval-resolution.service.ts
  - classification: FINANCIAL-GOVERNANCE SOURCE+TESTS (core of #752)
- `09085c97fef5b9c2d1d4d786a16d7c700e5f6c3d` tree `7e8bd3b80bc56a5053c648a64d6b2632e5308b7f` parent `4fa77009309a7e776c61cf1ea501bfca0e4d8b02` — docs(governance): register HA752-12..16, non-wrapper route and unlinked-page classification
  - M docs/opsiq/status/MASTER_REMEDIATION_LEDGER.md
  - A docs/opsiq/status/NON_WRAPPER_ROUTE_CLASSIFICATION.md
  - classification: EVIDENCE/INVENTORY (separable without losing evidence)
- `c78a42689186fb74848b0ac1c5db5b99a1e76707` tree `e02a3924531ae223b611d0f7827ba3eb1ff6f531` parent `09085c97fef5b9c2d1d4d786a16d7c700e5f6c3d` — test(browser): flow 61 drives the real delegate and owner package controls; register UX-W findings
  - M docs/opsiq/status/MASTER_REMEDIATION_LEDGER.md
  - M tests/browser/61-governed-financial-execution.spec.ts
  - classification: BROWSER ACCEPTANCE (depends on #752 seed + UI; separable only with its seed)
- `13a70e2c4d7b704a55cee708b59a5f70f786d897` tree `3653618f89e8c33e95d08b0c56f9172d368caa85` parent `c78a42689186fb74848b0ac1c5db5b99a1e76707` — docs(governance): register Duet A-01..A-22 reconciliation and priority plan
  - M docs/opsiq/status/MASTER_REMEDIATION_LEDGER.md
  - classification: EVIDENCE/INVENTORY (separable without losing evidence)
- `d9e30736ab54a687c66082932e8d4b973d6f3681` tree `4d7e9d9aeac9dddb1909448a92f90ba0b760ad38` parent `13a70e2c4d7b704a55cee708b59a5f70f786d897` — docs(governance): record owner decision on human proof rejection, branch-separation plan and A-01 investigatio
  - M docs/opsiq/status/MASTER_REMEDIATION_LEDGER.md
  - classification: EVIDENCE/INVENTORY (separable without losing evidence)

### claude/proof-human-rejection (base main 74232da08)

- `4d4ff39f8afd4b02b9dc178af462d672c309568a` tree `1217c8462ad46ea334a3de38d1955c39527d36e0` parent `74232da08299563ee3f81b00117e4d17770ea554` — feat(proof): authorised human rejection of AI-prechecked evidence, re-authorised in the reviewing transaction
  - M src/__tests__/api/owner/tasks/task-workflow.db.test.ts
  - A src/__tests__/services/execution/proof-human-rejection.db.test.ts
  - M src/app/api/owner/tasks/[taskId]/proof/review/route.ts
  - M src/domain/execution/proof.ts
  - A src/services/execution/proof-review-authority.service.ts
  - M src/services/execution/proof.service.ts
  - M src/services/execution/task-workflow.service.ts
  - M src/services/routes/guided-execution-handlers.ts
  - classification: PROOF HUMAN REVIEW
- `34b11f43e8742d63aaa9c4b679ddb8d27f9b8c6f` tree `f2d84d36386fc3e319cfdd849adf06057f761ef8` parent `4d4ff39f8afd4b02b9dc178af462d672c309568a` — feat(work): plain-language review choices and worker correction guidance
  - M src/__tests__/components/owner-task-detail-page-presentation.test.tsx
  - M src/app/(authenticated)/owner/tasks/[taskId]/page.tsx
  - M src/app/(authenticated)/work/page.tsx
  - M src/app/api/employee/tasks/route.ts
  - A src/services/execution/worker-evidence-guidance.service.ts
  - classification: PROOF HUMAN REVIEW
- `82bb8a4d3e952be1f9f329db642b96f75b863e3d` tree `53d6bc7ff90179968ef93e234e32788117149a4b` parent `34b11f43e8742d63aaa9c4b679ddb8d27f9b8c6f` — test(proof): type the cleanup helper (lint:ratchet changed-file error)
  - M src/__tests__/services/execution/proof-human-rejection.db.test.ts
  - classification: PROOF HUMAN REVIEW

### claude/a01-diagnostic-credential (base main 74232da08)

- `90c800707fe58efb5a0dd432258bcc3c61018880` tree `74c110cfac6de4dbc0d5d64060117528111ac699` parent `74232da08299563ee3f81b00117e4d17770ea554` — fix(security): login-diagnostic route no longer holds an account identity or password in source
  - A src/__tests__/api/internal/login-diagnostic-credential.test.ts
  - M src/app/api/internal/login-diagnostic/route.ts
  - classification: SECURITY A-01


## Addendum 2026-12-21 (later commits)
- `claude/a01-diagnostic-credential`: `712a5f7f5e00f9af0ec9b384b4a04957a38ec053` (tree `5a95b4592c4978f17dd517dbf2dff24d7e362251`, production gate) then `1743ebb13fab1dead651bd423158d409b9960e8e` (tree `26777bbdaae3bb1f6e7622051bfa0170f97d0a72`, deployment suppression).
- `claude/proof-human-rejection`: `1484cf19140aff74c7a8993f6f9754a98fdb31b3` (tree `2f4a8c2180e0f37492f262b6c0e5d2d9b9638e4a`, deployment suppression) on top of `82bb8a4d3`.
- `claude/finance-assignment-source`: `ef1b59a82` (this inventory) and a following ledger commit.
- Because each branch lists itself in `vercel.json` and the freeze test, pairwise merges now conflict textually in those two files only; resolution is a union of keys.
