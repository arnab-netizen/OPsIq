# Intuit production assessment: prepared answer sheet and live re-check (2026-12-05)

Status: DRAFT for the account holder. Nothing here has been submitted to Intuit, no production QuickBooks configuration exists, and no attestation is made on anyone's behalf. Each answer states its evidence class. Where the evidence is not current, the answer says so, and the account holder must not attest to it.

The portal questionnaire itself was not readable from the build environment (Intuit hosts are blocked by the network policy). The topics below are the ones the pre-portal evidence pack (INTUIT_PRODUCTION_PRE_PORTAL_EVIDENCE.md, section 3 and section 10) already maps to Intuit's published security, privacy and data-handling requirements. Transcribe by topic; do not paste a status stronger than the one given.

## A. Live re-check against production, read-only, 2026-12-05

| Item | Observed | Meaning |
|---|---|---|
| QuickBooks connections in production | 0 rows in `qbo_connections` | QuickBooks is unused in production; no Intuit data is held |
| Erasure migration `20261025090000_qbo_governed_privacy_erasure` | Applied (193 migrations applied; it is within the latest five) | The governed erasure capability exists in the production schema |
| Role `opsiq_privacy_eraser` | Exists, NOLOGIN; granted only to the schema owner role; not granted to `opsiq_app` | The application login cannot delete guarded evidence. No dedicated operator login has been created, so no erasure can be run today |
| `opsiq_app` runtime role | Exists with login | Least-privilege runtime role is in place |
| Neon `history_retention_seconds` | 21600 (6 h), unchanged since 2026-10-26 | Still a `GLOBAL_SECURE_DELETE` domain. The decision to set 0 is not taken (see C3) |
| Repository visibility | PUBLIC | Relevant only to GitHub-artifact whole-database backups, which are disabled |
| `scheduled-backup.yml` | `disabled_manually`; last run 2026-10-28, failure | No GitHub-artifact backup runs |
| `scheduled-backup-r2.yml` | One run: manual dispatch 2026-11-17, FAILED at the preflight step because all of `DATABASE_URL`, `AGE_RECIPIENT`, `AGE_ESCROW_RECIPIENT`, `R2_ENDPOINT`, `R2_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `MANIFEST_SIGNING_KEY` were empty | The R2 backup code is merged and fails closed. It has never produced a backup. This is a provisioning gap, not a code defect |
| `restore-rehearsal-r2.yml` | 0 runs | No restore rehearsal has ever been performed |
| GitHub Environments `backup-write`, `backup-recovery` | Not readable through the available GitHub access (path not permitted) | Existence unverified; the failed run shows the secrets are not available to that workflow |

## B. Answer sheet (by topic)

| Topic | Answer to give | Evidence class | Do not claim |
|---|---|---|---|
| Transport security | HTTPS only; redirect URIs validated as https | SOURCE_VERIFIED, HOSTED_VERIFIED | A TLS version policy (UNVERIFIED) |
| Authentication to Intuit | OAuth 2.0 authorization code, one-time state, realm binding | SOURCE_VERIFIED, SANDBOX_VERIFIED (2026-10-25 acceptance) | That production OAuth has run |
| Scope | Single accounting scope only. Read-only is enforced by OpsIQ code, not by the scope | SOURCE_VERIFIED | That the scope itself is read-only |
| Token storage | AES-256-GCM at rest; key from environment, absent from production by design | SOURCE_VERIFIED | A key-rotation procedure (UNVERIFIED) |
| Tenant isolation | Workspace-bound composite foreign keys on all qbo tables; sandbox evidence isolated by trigger | SOURCE_VERIFIED | An independent isolation test (UNVERIFIED) |
| Access control | QuickBooks routes require owner-manage capability, a workspace and a user actor, enforced server-side | SOURCE_VERIFIED, EXECUTED_TEST | |
| Webhooks | HMAC-verified, size-bounded, asynchronous, idempotent. Unsigned and bad-signature POSTs return 401 in production (tested 2026-10-25). The production verifier token is intentionally unset | HOSTED_VERIFIED (negative paths only) | That a signed production webhook has been received |
| AI and third parties | No AI provider key exists in the production environment, so QuickBooks data reaches no third-party model. Re-check if a key is ever added | HOSTED_VERIFIED (by name only; the env listing tool is not to be used again, so re-confirm in the dashboard) | |
| Data retention | Disconnect revokes at Intuit, deletes token ciphertext, keeps imported history. Report snapshots and provenance are append-only | SOURCE_VERIFIED, EXECUTED_TEST | Self-service deletion (none exists) |
| Deletion on request | Governed operator-run erasure (request, dry-run, second-operator approval, execute, verify); CLI only; database-only erasure is never reported complete | EXECUTED_TEST (27 of 27 erasure tests, disposable database); production schema and role exist | That an erasure has run in production, or that deletion is instant or global |
| Backup and recovery | The honest answer is: not operational. R2 encrypted backup code is merged and fail-closed; it has never succeeded and no restore has been rehearsed | HOSTED_VERIFIED (failed run record) | Any working backup, any tested recovery |
| Monitoring | Sentry DSN present in production; alert routing not verified | HOSTED_VERIFIED (presence only) | Alert routing |
| Dependency management | Dependabot configured; GitHub reports 28 open advisories on the default branch (22 moderate, 6 low) | HOSTED_VERIFIED | A clean scan |
| Incident response | A written guide exists; never exercised | SOURCE_VERIFIED | An exercised plan |
| Privacy, terms, support pages | Amended and rendered; marked as not lawyer-reviewed | SOURCE_VERIFIED | Lawyer review |
| Sale of data | The code does not sell or share QuickBooks data. The exact Intuit clause has not been confirmed by counsel | SOURCE_VERIFIED (code only) | A public "we do not sell data" statement tied to Intuit's clause |

## C. Account-holder actions that remain (nothing else is outstanding for this lane)

1. Open the Intuit developer portal and complete the production assessment yourself: the questionnaire attestations are yours to make and cannot be made by Claude. Use section B; where an answer reads "do not claim", leave that claim out.
2. After approval, request production keys, set them yourself in the production environment (never in chat or the repository), and keep QuickBooks disabled until the release hold is lifted.
3. Decide Neon `history_retention_seconds` before any first QuickBooks connection. Setting 0 removes point-in-time recovery, and no working backup exists, so this decision is coupled to C4.
4. Provision R2 backup (bucket, age recipients, signing key, credentials) in the `backup-write` environment, then supervise one backup and one restore rehearsal. Claude cannot create provider accounts or hold these secrets.
5. Create dedicated operator logins for the erasure role (two named people, never the app login) only when an erasure process is wanted before enablement.
6. Decide the repository visibility question for any GitHub-artifact backup path (moot if R2 is the only path).
7. Confirm the Intuit data-sale clause with counsel, and decide lawyer review of the three legal pages.
