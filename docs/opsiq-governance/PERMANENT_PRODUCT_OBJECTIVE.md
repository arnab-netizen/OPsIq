# OpsIQ Permanent Product Objective

**Status:** authoritative. Every Claude Code session and every other agent MUST read this before significant work. Referenced from `CLAUDE.md`.
**Authority:** issued by the owner in the 2026-12-06 strategic directives. The 2026-06-27 owner instructions summarised in section 2 are **recovered paraphrases, not verbatim transcripts**; the original conversation records are not in this repository.
**Change control:** this document may be changed only with explicit written owner authorization. Neither Claude nor ChatGPT may alter it because of implementation convenience, temporary beta restrictions, marketing experiments, acquisition channels, individual customer segments or unsupported commercial assumptions.

## 1. Objective

OpsIQ shall become a commercially successful, comprehensive, integrated business operating intelligence and execution system. It helps owners start, operate, manage, recover, improve, grow and scale businesses safely and profitably while progressively reducing owner workload and improving measurable business outcomes.

It must not become merely a diagnosis tool, advisory dashboard, collection of calculators, financial reporting application, CRM, chatbot or task manager.

**Owner-controlled is never silently redefined as owner-executed.** Material decisions stay under appropriate owner control. Routine authorized work is delegated or automated where safe, practical and commercially justified. Single-owner businesses and delegated-team businesses are both supported; neither requires unnecessary employees or approvals.

Canonical lifecycle (the common governed backbone for every domain):

Business Facts → Business Condition → Diagnosis → Alternative Evaluation → Decision → Authority Validation → Approval or Standing Policy → Execution → Monitoring → Proof → Outcome → Learning → Reassessment.

Scope: finance, budgets, cash protection, profitability, sales, marketing, customers, operations, processes, SOPs, staff, training, procurement, inventory, equipment, compliance, risk, opportunities, startup guidance, strategy, remote ownership and multi-location management.

## 2. Recovered 2026-06-27 owner instructions (paraphrase)

- Owner-first Jarvis and business command-and-control co-pilot; reduce low-value owner workload; escalate material decisions.
- Protect profit, cash and business continuity.
- Personalized, reusable, versioned SOPs, checklists and paperwork; one-time approval of stable procedures, then exception-based escalation where appropriate.
- Observation-based, personalized staff training; continuous process review and improvement.
- Equipment, competency and practical capacity constrain recommendations.
- A 360-degree, owner-controlled, proof-backed, financially disciplined operating system.
- Reject unsafe growth, unreliable data, bad contracts, inappropriate pricing, fake execution, compliance exposure and excessive owner workload.

Repository corroboration (not the source): the Jarvis-for-business 360° gap audit (2026-06-27) and the Jarvis 360 slices implemented 2026-06-28. The audit file is **no longer in the working tree**: the public-readiness cleanup (`abd37f80c`, PR #448, 2026-09-12) deleted about 8,300 files, including the Owner Mode and Jarvis audit reports, and `a53ae223f` removed the Jarvis cascade audits under `docs/archive/2026-07-04-pre-owner-use-consolidation/`. Recover them from history, for example `git show 6e281f663:OPSIQ_JARVIS_BUSINESS_360_GAP_AUDIT.md`. Deleted historical evidence is not evidence that the objective changed.

## 3. Sequencing is not scope reduction

Domains are completed one at a time, each to a commercially viable, operationally verified standard. That is an implementation and commercialization sequence. The permanent scope in section 1 never shrinks. Shared platform capabilities (delegation, authorization, proof, outcome measurement, learning, reassessment) are not deferred as unrelated future domains: the first commercial domain must demonstrate the minimum complete operating loop.

## 4. Reuse-first rule (every proposed change, in order)

1. Existing capability usable unchanged. 2. Configuration. 3. Composition. 4. Safe runtime exposure. 5. Extension of an existing implementation. 6. Defect repair. 7. Justified consolidation. 8. Genuinely new implementation.

Before new functionality: name the existing alternatives by exact repository path and say why they are insufficient. Minimise total lifecycle complexity, not line count. Do not trade away correctness, security, usability, maintainability or completeness for a lower code count. No duplicate architecture. Do not merge metrics whose names look alike but whose semantics differ.

Every proposed capability states: intended customer outcome; reusable components; canonical source of truth; authorized runtime consumer; required persistence; authorization and isolation; integration with the shared backbone; acceptance criteria; minimum implementation; maintenance implications. No production domain engine without an identified runtime integration.

## 4a. FirstTry read-only reuse (owner directive 2026-12-12; permanent amendment)

FirstTry (`Firsttry-Solutions/Firsttry`) may be investigated **read-only** for proven components, patterns and tests that close existing OpsIQ requirement gaps or add customer value. Every candidate is first reconciled against the latest OpsIQ source, active branches, outstanding requirements and schedule, and recorded once in `FIRSTTRY_REUSE_REGISTER.md` (the only place candidates and dispositions live). Prefer closing existing gaps over adding scope; no duplicate functionality. Never modify FirstTry, create a bridge repository, merge the products or add a cross-product runtime dependency. Licence (FSAL 1.0) and ownership are unverified: patterns and independently written code only, no verbatim copying, until the owner records clearance. Full OpsIQ scope is unchanged.

## 4b. Balanced execution (owner directive 2026-12-12; supplements, never narrows, sections 1-4a)
Maximum verified capability with minimum necessary code, tokens, agents and infrastructure; efficiency never justifies incomplete functionality, weak security or unsupported claims. Every requirement stays tracked with an ID, outcome, status, dependency, review date, acceptance condition, evidence and next action; a deferral needs a reason, dependency, review date and closure condition. Reuse order is section 4 (including bounded, licence-checked mature public components; never a second auth authority, authorisation engine, workflow engine or ledger without justified necessity; external code is untrusted). Agents only for genuinely independent, bounded work. Focused tests while developing, full gates at established gates, real-PostgreSQL CI where database behaviour matters; never weaken a test for green. A capability is complete only when UI -> API -> authorisation -> domain service -> persistence -> execution -> audit -> verification -> outcome is verified or each missing link is justified. Cycle = reconcile state -> pick highest-leverage authorised item -> minimum complete change -> proportionate verification -> update the existing ledger -> next item; repeated reports or reruns are not progress. A blocker stops only what it affects. Commercial entry hypotheses (cash/profitability, intelligent operations, enterprise governance) are entry points, not scope limits. Management review dates (targets, not forecasts; do not silently change): 2026-12-18, 2026-12-25, 2027-01-08, 2027-01-22, 2027-02-12, 2027-03-12, 2027-04-09. RELEASE_HOLD, Gate 2, PR-B, migration, deployment, spending, outreach and exact-SHA boundaries are unchanged.

## 5. Evidence discipline

- A runtime caller's absence does not prove an engine must be rebuilt; an engine, API, test or schema does not prove a working customer capability.
- Internal benchmarks, self-authored scenario scores and passing tests are not evidence of real customer value. Synthetic fixtures are labelled synthetic; no actual business outcome is claimed without authorized real-world evidence.
- A domain is complete only when its approved customer workflows are operationally verified.
- Zero measured customers is not evidence of zero market demand; missing analytics is not proof of zero exposure. Keep lack of measurement, distribution, positioning, onboarding, product-value and pricing failure distinct; preserve UNKNOWN where evidence is unavailable.
- Public and README claims describe only verified, reachable functionality (see `docs/capability-truth-ledger/`).

## 6. Authorization classes

| Class | Meaning | Examples |
|---|---|---|
| Owner-authorized | Owner text or exact-SHA authorization exists | `docs/opsiq/commercial/OWNER_DECISIONS.md`; 2026-11-20 acquisition directive; PR #730 RELEASE_HOLD (exact head `7441ad65`); the 2026-12-06 directives |
| Agent recommendation | Proposed by Claude/ChatGPT; not an owner decision | roadmaps, audits, ledgers |
| Self-issued approval | An agent report declaring approval; **not** an owner decision | `ee34fa442` "approved for controlled beta" (2026-05-18) |
| Unverified | No owner text found | README rewrite `abd37f80c` (2026-09-12); nav presentation `4b0d141d1` (2026-09-10) — these narrowed *exposure and documentation*, not the permanent objective |

Where owner authorization cannot be established, record "unverified", not "unauthorized".

## 7. Temporary restrictions register

A restriction is legitimate only with a justification, a dependency and a closure condition. Restrictions without these are defects to correct. Nothing here narrows section 1.

| Restriction | Source | Justification | Dependency | Closure condition |
|---|---|---|---|---|
| Team invitation: lifecycle IMPLEMENTED on branch (LOCAL_PROVEN; not released) | `src/services/auth/workspace-invitation.service.ts`, `src/app/api/onboarding/invite*`, `src/app/api/auth/accept-invite`, `src/app/accept-invite` | Earlier flow created active passwordless members; replaced by token issuance (sha256 at rest), email, single-use redemption, activation only after redemption, expiry/revoke/resend with token rotation, least-privilege roles only, audit | New additive migration `20261212010000_workspace_invitations` needs owner-approved production migration (separate from the R6 batch) and an owner exact-SHA release; owner-facing send/resend/revoke UI added at `/owner/team` (not linked in navigation; nav registration follows the preview restrictions row); session revocation on member removal already exists in `employee-lifecycle.service.ts`; beta-cap/seat limits are not enforced at redemption | Real-PostgreSQL CI at the final SHA, migration approved and applied, nav exposure approved, then released under RELEASE_HOLD terms |
| Secure identity gap inventory (2026-12-12; target 2026-12-25) | `src/services/auth/*`, `prisma/schema.prisma` model `Session`, `src/app/api/auth/*` | Verified by search: no MFA/TOTP, no SSO/SCIM, no self-service session list/revoke; `sessions.token` is stored raw (unique), not hashed; password-reset and invitation tokens are already hashed | Each is a separate additive slice (self-service session list/revoke and hashed session lookup first; then TOTP MFA via a licence-checked maintained library; SSO/SCIM last); none changes existing login behaviour until released | Slices implemented with real-DB tests; migrations need owner-approved production migration; release under RELEASE_HOLD |
| Invitation seat limit and beta admission (2026-12-12) | `src/services/auth/workspace-invitation.service.ts` (`MAX_ACTIVE_MEMBERS_PER_WORKSPACE = 25`) | No member-seat entitlement exists in the repo; beta admission/capacity (`canAdmitSignup`, `countCapacityUsage`) counts new beta WORKSPACES, so an invited colleague joining an admitted workspace consumes no beta capacity; a fixed beta team-size ceiling is enforced at issue and at redemption under one per-workspace lock | Constant, not a plan entitlement; admission mode is not consulted for invited colleagues (an owner who already holds an admitted workspace may add team members) | Move the ceiling to the plan entitlement once pricing tiers define seats; owner confirms that invited colleagues bypass workspace-level beta admission |
| Session tokens hashed at rest (2026-12-12) | `src/services/auth/session-token.ts`, `session-lifecycle.service.ts`, `src/services/auth.ts` lookup | New sessions store `h1:`+sha256; sessions issued earlier keep their raw token and stay valid (dual lookup; a presented `h1:` value never matches literally). No schema change. Rollback to the previous build signs out users holding hashed sessions (they re-login); no data loss | Legacy raw rows persist until an owner-approved backfill (`scripts/backfill-session-token-hashes.sql`) runs; the dual lookup stays until then | Owner authorises the backfill on production; then remove the legacy key from `sessionLookupKeys` |
| TOTP MFA, recovery codes, session assurance (2026-12-12; IMPLEMENTED on branch, LOCAL_PROVEN, not released) | `src/services/auth/mfa.service.ts`, `src/app/api/auth/mfa/*`, `src/app/login/page.tsx`, `/settings/security` (unlinked), `otpauth` (MIT) | A verified password alone yields only a single-use 5-minute challenge for an enrolled account; session issued by the canonical lifecycle with `mfaVerifiedAt`; codes single-use (atomic step claim), recovery codes hashed and single-use, attempts counted atomically and capped at 5, per-IP rate limit, secret AES-256-GCM at rest | TOTP is phishable, so WebAuthn passkeys were added on the branch (`passkey.service.ts`, `/api/auth/passkeys*`, `/api/auth/mfa/passkey/*`, `@simplewebauthn/*` MIT; user verification required, origin/RP-bound, single-use challenges, atomic counter, public key only; additive migration `20261212050000_user_passkeys` also needs owner-approved production migration; LOCAL_PROVEN with a software ES256 authenticator, no real-device/browser proof yet, no attestation policy or passkey-based account recovery); remaining gap: MFA is optional per user, not enforced for owners/admins; no QR rendering (manual key); additive migration `20261212020000_user_mfa` needs an owner-approved production migration; enrolment is unavailable (fail-closed 503) until the owner provisions `MFA_SECRET_ENCRYPTION_KEY` | Owner provisions the key and approves the migration; real-device passkey proof on a hosted preview (owner-approved environment); enforcement policy for privileged roles decided by owner; SSO/SCIM per enterprise roadmap (after 2026-12-25 org-scope work) |
| Organisational scope and delegated execution baseline (2026-12-12; target 2026-12-25) | `prisma/schema.prisma` (`WorkspaceMembership.managerId/allowedTaskTypes/authorityLimits`, `DelegatedTask`, `BudgetAuthority`, `OwnerStandingInstruction`) | Verified by search: no organisation-unit/location/site model exists; membership `authorityLimits`/`allowedTaskTypes` are stored but no policy or service reads them to bound execution (only the invitation service clears them on reactivation); delegated tasks are workspace-scoped with a single assignee | Single-workspace scope only: multi-location and remote-ownership scoping are not yet expressible | Slice 1: enforce `allowedTaskTypes`/`authorityLimits` in the existing delegation/approval policy (reuse, no schema change); slice 2: additive scope entity (location/unit) with membership scoping and tenant-isolation tests; owner-approved migration before release |
| Self-serve owner narrowed to `OWNER_SCOPED_CAPABILITIES` | `src/policies/capability-check.ts` | Self-serve owners previously inherited the internal ADMIN_OR_PORTFOLIO_MANAGER bundle | Least-privilege owner/manager/supervisor/staff role set mapped to existing workflows | Minimum permissions added through the central capability layer, with isolation and separation-of-duty tests |
| Nav "Preview", hidden or unlinked pages | `src/ui/shell/sidebar-nav.tsx` | UX clarity during controlled beta; recorded per-item defects (e.g. missing `businessId`, unwired signals) | Each recorded defect fixed or re-justified | Each item re-evaluated and linked, or its reason re-recorded |
| Paywall off, price unset, payment disabled | `OWNER_DECISIONS.md` | Owner commercial decisions | Price, live Paddle approval, sandbox E2E | Owner decision |
| RELEASE_HOLD | `vercel.json`, PR #730 | Owner-authorized freeze of Git-triggered main deploys | Exact-SHA owner release authorization | Owner lifts it in a reviewed change |
| FirstTry code/text reuse limited to patterns | `FIRSTTRY_REUSE_REGISTER.md` | FSAL 1.0 licence and copyright holder unverified | Owner written clearance or confirmation patterns-only suffices | Owner records clearance in the register |
| Cold first-touch outreach paused | `docs/opsiq/acquisition/ACQUISITION_POLICY.md` | Owner directive 2026-11-20 | Owner decision | Owner decision |
| Evidence-pack production signing | `docs/opsiq-governance/FIRSTTRY_REUSE_REGISTER.md` rows 1-10 | Production exports are explicitly UNSIGNED until the service key pair is provisioned | Owner provisions the signing key pair and publishes its fingerprint out-of-band | Signed pack verified against the published fingerprint |
| Private evidence location, historical disclosure remediation | `docs/opsiq/trust/INTERNAL_TRUST_FACTS_REGISTER.md` | Detailed production-configuration evidence must not be public; an earlier branch commit (`76e03df85`) and identifiers in the owner approval package are public | Owner names a private location and decides on any history rewrite | Detailed evidence preserved privately; owner records remediation decision |
| Trust documentation unpublished; retention policy and legal review | `docs/opsiq/trust/TRUST_DOCUMENT_DRAFTS.md` | No retention policy, disclosure terms, contact address or DPA review exist | Owner and legal decisions | Approved, published documents; customer-visible deletion receipt built to the policy |
| Remote-operations engine not wired | `src/domain/remote-operations` | Not yet needed by the first commercial domain | First domain with location-scoped work | Persistence and runtime integration added when a domain requires it |
| Scheduler narrow (daily; budget reassessment only) | `vercel.json`, `src/infra/scheduler-handlers.ts` | Owner-controlled cron cadence | Domain verify-route reassessment wiring | Reassessment, learning and monitoring cover every domain in the loop |

Temporary restrictions must not become permanent through neglect: each is reviewed whenever its dependency changes.

## 8. Course correction

Before each meaningful implementation package, compare the proposed work with this objective. If an unnecessary restriction, duplicate implementation, disconnected capability or strategic deviation is found, propose the smallest safe correction. Do not silently alter permanent objectives, commercial authorization, security policy or production release controls.
