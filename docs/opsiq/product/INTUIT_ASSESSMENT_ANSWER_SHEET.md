# Intuit production assessment: prepared answer sheet (revision 2, 2026-12-05)

Status: PREPARATION ONLY. Submission readiness: NOT READY (section C). Nothing here has been submitted to Intuit, production QuickBooks is not configured, and no attestation is made on anyone's behalf. Each answer states its evidence class. Where the truthful answer is negative, unresolved or unverified, it is written that way and must be given that way. Unfavourable answers are not omitted.

The Intuit portal questionnaire was not readable from the build environment (Intuit hosts are blocked by the network policy, and the public requirements page renders client-side). The topics below follow the pre-portal evidence pack (INTUIT_PRODUCTION_PRE_PORTAL_EVIDENCE.md, sections 3 and 10). Transcribe by topic against the real questionnaire and answer every real question truthfully, including ones this sheet does not cover.

## A. What the 2026-12-05 read-only production checks do and do not show

| Observation | What it supports | What it does NOT establish |
|---|---|---|
| Every `qbo_*` table has 0 rows; 0 connections | No Intuit data is held in the production database today | That Intuit data never existed. A 6-hour point-in-time window is retained, so earlier states cannot be inspected; provider logs, error-monitoring events, operator exports, local copies and earlier backups were not inventoried |
| The one non-primary database branch (created 2026-09-01) has no `qbo_*` tables | It cannot hold Intuit data | That it holds no other personal data: it is a copy of production owner data as of that date and is in the privacy-deletion inventory |
| The erasure migration is applied and the erasure role exists | The schema for governed erasure is installed | That an erasure service is operational. No dedicated operator logins exist, the dual-control staffing is unmet, custody of the operator connection string is unconfirmed, and no erasure has ever run in production |
| No AI provider key is configured in production | The application's AI provider resolves to its deterministic fallback | That no Intuit-derived data leaves OpsIQ. Hosting, database, error-monitoring, email and analytics processors exist; the data each would see for Intuit-derived content has not been inventoried or contractually reviewed (code-level redaction only) |
| Backup | Encrypted backup code is merged and fails closed | That any backup exists. It has never succeeded, and no restore has been rehearsed |

## B. Answer sheet by topic

| Topic | Truthful answer | Evidence class | Do not claim |
|---|---|---|---|
| Transport security | HTTPS only; redirect URIs validated as https | SOURCE_VERIFIED, HOSTED_VERIFIED | A TLS version policy (UNVERIFIED) |
| Authentication to Intuit | OAuth 2.0 authorization code, one-time state, realm binding | SOURCE_VERIFIED, SANDBOX_VERIFIED (2026-10-25) | That production OAuth has ever run |
| Scope | One accounting scope; read-only is enforced by OpsIQ code, not by the scope | SOURCE_VERIFIED | That the scope is read-only |
| Token storage | AES-256-GCM at rest; key from environment, absent from production by design | SOURCE_VERIFIED | A key-rotation procedure (UNVERIFIED) |
| Tenant isolation | Workspace-bound foreign keys on all `qbo_*` tables | SOURCE_VERIFIED | An independent isolation test (UNVERIFIED) |
| Access control | Owner-manage capability and workspace enforced server-side | SOURCE_VERIFIED, EXECUTED_TEST | |
| Webhooks | HMAC-verified, size-bounded, asynchronous, idempotent. Unsigned and bad-signature requests are rejected in production (tested 2026-10-25) | HOSTED_VERIFIED (negative paths only) | That a signed production webhook has been received |
| Third-party processing | State the processors OpsIQ uses and say the data flow for Intuit-derived content to each has not been formally inventoried. State that no AI provider is configured today | UNVERIFIED (processor inventory) | "No external transfers" |
| Data retention | Disconnect revokes at Intuit and deletes token ciphertext; imported history is kept; snapshots and provenance are append-only | SOURCE_VERIFIED, EXECUTED_TEST | Self-service deletion (none exists) |
| Deletion on request | A governed, operator-run erasure design exists and its 27 tests pass on a disposable database. It is not operational: no dual-control operators, never run in production, database-only erasure is never reported complete, and provider-held copies are separate domains | EXECUTED_TEST (disposable DB) | That deletion is available, immediate or global |
| Backup and recovery | Not operational. Recovery today rests on the provider's 6-hour history window only | HOSTED_VERIFIED | Any working backup or tested recovery |
| Monitoring | Error-monitoring is configured; alert routing is unverified | HOSTED_VERIFIED (presence) | Alert routing |
| Vulnerability management | Automated dependency tooling is configured; open advisories exist on the default branch | HOSTED_VERIFIED | A clean scan |
| Incident response | A written guide exists and has never been exercised | SOURCE_VERIFIED | An exercised plan |
| Legal pages | Privacy, terms and support pages are amended; they state they have not been lawyer-reviewed | SOURCE_VERIFIED | Lawyer review |
| Sale or sharing of data | The code does not sell or share QuickBooks data; the exact Intuit clause is unconfirmed by counsel | SOURCE_VERIFIED (code only) | A public "we do not sell data" statement tied to Intuit's clause |
| Partner eligibility | Open question: the Intuit developer site states its App Partner Program covers partners based in the US, UK, Australia and Canada. Whether that applies to production keys for the account holder's jurisdiction has not been verified | UNVERIFIED | That eligibility is confirmed |

## C. Submission readiness: NOT READY

Material deficiencies that must be answered as negative or unresolved if asked, or resolved first:
1. No operational backup or restore, and no rehearsed recovery.
2. Erasure not operational: dual-control staffing, operator logins and connection-string custody absent.
3. Processor data-flow inventory for Intuit-derived content not done.
4. Deletion lag in provider history (6 hours) and in provider-held copies is not yet reconciled in the privacy text (see D).
5. Legal pages not lawyer-reviewed; data-sale clause unconfirmed.
6. Several evidence rows UNVERIFIED (TLS policy, key rotation, alert routing, incident drill).
7. Jurisdiction eligibility unverified.

## D. Deletion contract versus Intuit's requirement (reconciliation)

Intuit requires effective secure deletion and a privacy policy that states retention and deletion practice. As far as this pack has established, it does not expressly prescribe a zero-second history configuration (the exact definition text was not retrievable this pass; the earlier recorded wording, "permanent sanitisation so that the data is unrecoverable from any and all media", is unconfirmed against the live page).

The OpsIQ design already treats the provider history window as a time-bounded deletion domain: it leaves only when the window elapses, no restore or branch from a pre-erasure point is permitted during it, and global completion requires an attestation after that point. The "0 seconds" figure is an owner target in the design, not a structural requirement. Decision recorded 2026-12-05: retention stays at 6 hours until an independent encrypted backup, integrity check and isolated restore rehearsal succeed. Consequences: an erasure is reported database-complete first and globally complete only after 6 hours plus attestation of the other domains; the privacy text must state that deletion from provider history follows within that window; and the design's enablement gate (which still says 0 seconds) needs a one-line amendment by the owner before enablement.

Structural point to resolve before enabling QuickBooks: the whole-database backup is deliberately blocked whenever any `qbo_*` row exists. After the first connection there would be no independent backup of any kind, only the 6-hour window. Enabling QuickBooks therefore needs either an accepted decision that recovery rests on the provider window alone or a separate design for backing up non-Intuit data.

## E. Account-holder actions that remain

1. Complete the portal questionnaire yourself: the attestations are yours. Use section B and answer section C items truthfully. Confirm jurisdiction eligibility in the portal.
2. Provide a second, independent person for erasure approval (see the evidence record), or keep QuickBooks disabled.
3. Authorise (and add the payment method for) R2 provisioning, if you want the independent backup (see the evidence record for requirements and cost).
4. Confirm the data-sale clause with counsel and decide lawyer review of the legal pages.
