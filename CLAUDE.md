# OpsIQ repository rules for Claude Code

You are working inside the OpsIQ repository.

## Permanent product objective (authoritative — read first)
Before any significant work, read `docs/opsiq-governance/PERMANENT_PRODUCT_OBJECTIVE.md`. It is owner-issued and overrides convenience, beta restrictions, marketing experiments, acquisition channels and customer-segment pressure.

- OpsIQ is a comprehensive, integrated business operating intelligence and execution system that reduces owner workload and improves measurable business outcomes. It must never be narrowed, diluted, downgraded or silently redefined into a diagnosis tool, dashboard, calculator set, CRM, chatbot or task manager.
- Owner-controlled is never redefined as owner-executed. Material decisions stay with the owner; routine authorized work is delegated or automated where safe and justified.
- Domains are completed one at a time. That is sequencing, not scope reduction. Delegation, authorization, proof, outcomes, learning and reassessment are shared platform capabilities, not separate future domains.
- Reuse-first, in order: unchanged, configuration, composition, safe exposure, extension, defect repair, consolidation, new implementation. Name existing alternatives by path before writing new code. No parallel sources of truth, and do not merge metrics with different semantics.
- A restriction is legitimate only with a justification, a dependency and a closure condition (register in the objective document). Do not let temporary restrictions become permanent.
- Only the owner can authorize a material strategic deviation. An agent report, a self-issued approval or a roadmap is not an owner decision. Record unknown authorization as "unverified".
- README and public claims describe only verified, reachable functionality. Internal benchmarks and synthetic scores are not evidence of customer value.
- RELEASE_HOLD and every existing authorization boundary below stay in force.

## Product truth
OpsIQ is a governed business intervention and consulting operating system.
It must model all four dimensions at all times:
1. consulting lifecycle stage
2. business condition
3. intervention mode and intervention phase
4. human execution reality

If any implementation drops one of those four dimensions, it is incorrect.

## Hard rules
- No TODOs, placeholders, stubs, or fake implementations.
- No business logic in UI components.
- No permission logic in pages or components. Use centralized policy checks.
- No state-transition logic in pages or components. Use centralized services/policies.
- No silent mutation of approved, issued, validated, or locked records.
- No collapsing distinct entities for convenience.
- No destructive deletes for governed records unless explicitly justified and restricted.
- All meaningful mutations must emit audit events.
- All write paths must validate input.
- All protected actions must enforce authorization server-side.
- All critical mutations must be idempotent or protected against duplicate submission.
- Use concurrency-safe update patterns for governed records where relevant.
- Keep internal-only vs client-visible classification in mind for sensitive records.

## Mandatory adaptive rule
Every significant change must route into governed re-evaluation of:
- BusinessConditionProfile
- InterventionMode
- InterventionPhase
- recommendation and action priority
- review cadence
- health status where applicable

Examples:
- new critical evidence
- KPI deterioration
- unresolved critical blocker
- failed implementation
- shock event
- scope change
- owner non-compliance on critical action
- major client loss
- key employee loss

## Technical defaults
- TypeScript
- Next.js App Router or existing repo equivalent
- Prisma + PostgreSQL or existing repo equivalent
- Zod or existing schema validation layer
- Centralized audit event helper
- Centralized policy/capability layer
- Structured folders: domain, services, policies, infra, ui


## Ambiguity resolution rule
- If a slice says "where relevant", treat it as required unless the slice has no such surface at all.
- If a slice says "if used", inspect the existing repo and follow the existing pattern rather than inventing a second pattern.
- If a slice says "groundwork", implement the minimum concrete schema/service/interface needed so later modules do not require rewrites.
- If something is genuinely impossible in the current slice without violating scope, do not guess; state the limitation explicitly in section G.

## Human-factors safety
Model only business-operational human variables:
- owner bottlenecking
- follow-through risk
- resistance to change
- communication breakdown
- morale fragility
- management capability
- key-person dependency
- accountability weakness

Do not model mental-health diagnosis, personality diagnosis, or pseudo-psychology.

## PR Cost Control and Root-Cause Closure

**MANDATORY — applies to all future commits and PRs.**

Full policy: `docs/opsiq-governance/PR_COST_AND_ROOT_CAUSE_POLICY.md`

Ten rules (enforced):

1. **PR_BUDGET_GATE**: Run `npx vitest run <affected-test>` locally before any CI push.
2. **Root-cause diagnosis before fix**: Write the root cause (what, why, how many instances) before touching code.
3. **Batch all instances**: Search the full codebase for every instance of the root cause before fixing any one of them.
4. **Close the root cause, not the symptom**: Fix passes only when no other file can produce the same failure by the same mechanism.
5. **No scope creep in fix commits**: Fix commits contain only the root-cause fix. Nothing else.
6. **Local lint + type check before push**: `npm run lint` and `npx tsc --noEmit` must both exit clean.
7. **One PR per root-cause class**: Do not mix unrelated root causes in a single PR.
8. **No fix-on-fix commits**: If a fix introduces a new failure, revert → rediagnose → push corrected fix.
9. **Commit message states root cause and local verification**: Must include defect class and "ran vitest run X, Y/Y pass".
10. **No new phase until previous phase CI is green on main**: Resolve all CI failures before starting new feature work.

## Standard validation commands

Run in this order before any commit. Stop at first failure:
```
npx tsc --noEmit
npx prisma validate
npm run build
npx vitest run <affected-test-file>
npm run lint
```

For Prisma schema changes, also run: `npx prisma format`

## Destructive-operation boundaries

**MAY NOT without explicit owner authority:**
- `git push --force` or `git push --force-with-lease` to main
- `git merge` into main (only via CI-gated PR)
- `git reset --hard` discarding committed work
- Prisma migration on a live database with existing data
- Deleting governed records (`CustomerRecord`, `PurchaseOrder`, `MarketingCampaign`, `OwnerApprovalRequest`, `AlertRule`, `ComplianceDeadline`)
- Rotating or exposing secrets
- Sending customer-facing communications
- Spending money or executing external financial transactions
- Modifying `audit_log` rows in any way

**MAY freely without prompt:**
- All read operations (git log, diff, status, fetch, branch, ls-tree, show)
- npm run build, lint, tsc --noEmit, vitest run, prisma validate, prisma format
- git add, git commit, git push -u origin (feature branch only)
- Creating or modifying files on the active feature branch
- Running local services or test databases

## Exact-SHA merge policy

A PR may be merged into main ONLY when:
1. Owner issues explicit written authorization at a named exact HEAD SHA.
2. All blocking CI checks are green at that exact SHA.
3. The PR is cleanly mergeable (no conflicts) at that SHA.
4. The authorization is invalidated if the PR HEAD advances past the named SHA.

Authorization for one SHA does not carry over to any other SHA.

## Owner approval boundaries

Claude must NEVER:
- Self-accept any stage or bundle
- Mark any bundle CLOSED without post-merge CI evidence
- Begin a new stage without explicit owner acceptance of the preceding stage
- Weaken auth, workspace enforcement, or DTO redaction to make gates green
- Merge PRs autonomously

## Active execution harness

Read `.claude/active-state.json` for the current factory stage, active bundle, blocking dependencies, and next target. Keep that file updated — it is the lightweight operating state. `execution_state.json` contains full historical record.

Read `docs/opsiq/status/REMAINING_STAGE_ACCEPTANCE.yaml` for the evidence ledger. Bundles transition PENDING → CLOSED only when all four evidence fields (`pr_sha`, `merge_sha`, `main_integration_run`, `db_verification_run`) are non-null.

## Response format
When asked to implement a slice, return exactly:
A. Files created
B. Files changed
C. Schema changes
D. Backend logic implemented
E. Frontend logic implemented
F. Acceptance criteria checklist
G. Known limitations
H. Manual verification steps
I. Trigger map
J. Failure modes covered
K. Events emitted
L. Automated tests added

Keep answers concise and factual.

## Permanent resource protection and continuation (owner directive 2026-12-10)
Supplements, never replaces, the rules above. Resource exhaustion means checkpoint, recover, continue — never abandon a requirement.
- Measure disk (`df -h`, `df -i`), memory (`free -m`, cgroup limits), context and token usage at session start, after each substantive checkpoint, and before any CI/build/subagent batch. Unavailable metric = UNKNOWN with reason; never fabricate. Use existing telemetry; build no monitoring platform.
- Warning (save checkpoint, notify briefly, find largest consumers, reduce output/parallelism): context ≥60%, known token budget ≥60%, disk ≥75% or <10 GB free, memory available <25%, first compaction, unexpected worker/dependency failure.
- Mandatory intervention (stop launching expensive work, checkpoint, notify, give continuation prompt): context ≥80%, token budget ≥80%, disk ≥85% or <5 GB, memory <15%, repeated compaction without progress, ENOSPC/inode exhaustion/dependency corruption, imminent worker termination. Context/token exhaustion needs a genuinely fresh session; do not claim one started unless confirmed.
- Disk: one canonical checkout, minimum justified worktrees; never symlink node_modules; keep latest three disposable runs per artifact class; never delete source changes, checkpoints, canonical evidence, migrations, production data/snapshots, credentials, FirstTry, or required git objects; no blanket `git clean`, no `git gc --prune=now`.
- Tokens: search before reading, filter logs deterministically, never paste whole CI logs, no re-audit of unchanged code, minimum subagents with bounded tasks, no status polling loops. Efficiency never weakens verification.
- Failure classes: implementation, regression-test, environment, dependency, infrastructure, configuration, baseline, governance blocker, external blocker, unresolved. Reproduce before changing; baseline-also-fails does not prove root cause; "database residue" needs confirmation in a clean DB. Never skip/weaken tests.
- Main discipline: a branch pass does not repair a failed main gate; do not bury a main repair in a larger release; no merge/deploy without owner authority.
- Checkpoint into the existing `.claude/active-state.json` (UTC time, HEAD/tree, CI run ids and SHAs, authority, resources, next action; no credentials) at session start, warning, before large builds/CI/compaction, after CI, before awaiting owner approval.
- Report format (≤200 words): CURRENT_HEAD, REQUIREMENT, COMPLETED, FAILED_AND_ROOT_CAUSE, EXACT_VALIDATION, DISK_USED_PERCENT, DISK_FREE, MEMORY_AVAILABLE, CONTEXT_USED_PERCENT, TOKEN_DELTA_PARENT, TOKEN_DELTA_SUBAGENTS, ACTIVE_CI, NEXT_AUTHORISED_ACTION, OWNER_ONLY_BLOCKERS, EXECUTION_STATUS.
