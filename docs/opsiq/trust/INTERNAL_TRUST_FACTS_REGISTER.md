# OpsIQ trust facts register — INTERNAL DRAFT (2026-12-12)

Single internal source for every future customer-facing trust or security document (security overview, data flow, subprocessors, retention and deletion, access control, tenant isolation, disclosure, incident response, backup and recovery, questionnaire answers, `security.txt`). **Not published. No legal commitment. No compliance, certification or assurance claim.** Owner decision 2026-12-12 authorises internal preparation only; publication, deployment, expenditure, legally binding terms and any DPA (legal review required) need separate approval. Do not copy FirstTry text (licence unverified); structure only.

Rules for this file: every fact has evidence (path, tool read, or "owner to confirm"); unknown stays UNKNOWN; no secret values, hostnames of private infrastructure, or exploit-relevant detail.

## A. Production configuration verified 2026-12-12 (Vercel project `o-ps-iq`, production target, variable NAMES only; values never read)
Present: `DATABASE_URL`, `AUTH_SECRET`, `CRON_SECRET`, `RESEND_API_KEY`, `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_CLARITY_PROJECT_ID`, `ALERT_FROM_EMAIL`, `BETA_REQUEST_NOTIFICATION_EMAIL`, `OPSIQ_DIAGNOSTIC_KEY`, `OPSIQ_REQUIRE_RUNTIME_ROLE`, `PUBLIC_BETA_ENABLED`, `PUBLIC_BETA_WORKSPACE_CAP`, `NEXT_PUBLIC_APP_URL`, `LOG_LEVEL`, `LOG_FORMAT`, private-owner pilot ids.
**Absent** (code references them, so the feature is not configured in production): `ASYMMETRIC_PRIVATE_KEY`/`ASYMMETRIC_PUBLIC_KEY`, `DECISION_SIGNING_SECRET`, `ANTHROPIC_*`, `OPENAI_*`, `STRIPE_*`, `PADDLE_*`, `QUICKBOOKS_*`, `GOOGLE_CLIENT_*`, `ENCRYPTION_KEY`, `OAUTH_TOKEN_ENCRYPTION_KEY`, `AWS_*`, `DATADOG_*`.
Limits: project-level variables only; team-shared or integration-injected variables are not enumerated here; presence is not proof of correct value.

## B. Data-flow and subprocessor inventory
| Provider | Purpose (evidence) | Production state | Data it can receive (from code; owner to confirm) | Region / retention |
|---|---|---|---|---|
| Vercel | Hosting, builds, web analytics (`@vercel/analytics`; page-view read 2026-12-12) | Active | Request metadata, application traffic | Function region UNKNOWN |
| Neon | PostgreSQL system of record (`@neondatabase/serverless`; MCP read 2026-12-10) | Active | All tenant data | Project region aws-us-east-2; Postgres 18; history retention 6 h; backups: one manual snapshot existed on 2026-12-10 |
| Resend | Transactional email: beta invites, alerts (`beta-invite-email.service.ts`) | Key present | Recipient email, first name, message content | UNKNOWN |
| Sentry | Error tracking, traces off (`infra/observability.ts`: `tracesSampleRate: 0`, `beforeSend` scrubber, free-text scrub) | DSN present | Scrubbed error events | Sentry region UNKNOWN |
| Microsoft Clarity | Session analytics on eligible public routes only, explicit consent required, masking set in Clarity dashboard (`lib/analytics/clarity-policy.ts`) | Project id present | Pseudonymous browsing behaviour after consent | Masking setting UNVERIFIED (dashboard) |
| GitHub | Source, CI, scheduled Search Console ingestion workflow | Active | Source code; CI uses synthetic test data (production data in CI: UNKNOWN, owner to confirm none) | n/a |
| Cloudflare R2 (backups) | Encrypted backup objects with a QuickBooks-exclusion gate (`privacy-erasure/r2-backup-domain.ts`) | Not evidenced in Vercel env; operator scripts | Database backups | UNKNOWN whether in use |
| Anthropic / OpenAI | AI features referenced in code | Keys absent in production | None as configured | n/a (re-check before enabling) |
| Stripe / Paddle | Billing code; paywall off by owner decision | Keys absent | None as configured | n/a |
| Intuit QuickBooks | Read-only business integration | Credentials absent | None as configured | n/a |
| Google OAuth | Sign-in / Search Console | Client credentials absent in Vercel env | None as configured | n/a |

## C. Controls and where the evidence lives (do not restate; cite)
- **Tenant isolation / access control:** `src/lib/canonical-route-enforcement` (`withCanonicalEnforcement`: verified workspace, capabilities, actor binding); central capability layer `src/policies/capability-check.ts`; route/enforcement scanners and `owner-outcome-tenant-integrity.db.test.ts`, `owner-outcome-evidence-pack.db.test.ts` (cross-workspace and cross-business 404).
- **Audit and integrity:** `src/infra/audit.ts` hash-chained events, `GET /api/audit/integrity` (`AUDIT_VERIFY_INTEGRITY`); outcome-chain evidence pack and offline verifier (see `FIRSTTRY_REUSE_REGISTER.md`).
- **Test-database safety:** `src/infra/test-database-guard.ts` refuses non-loopback test databases.
- **Existing runbooks (currency UNVERIFIED; engineering review required before any customer-facing use):** `docs/INCIDENT_RESPONSE_GUIDE.md`, `docs/DATABASE_BACKUP_RECOVERY_RUNBOOK.md`, `docs/BACKUP_AND_RESTORE_GUIDE.md`, `docs/PRIVACY_REQUEST_RUNBOOK.md`, `docs/ROLLBACK_RUNBOOK.md`. Privacy erasure tooling is operator-only (`scripts/privacy/*`); `POST /api/privacy-requests` is intake only.

## D. Unknown facts and owner decisions needed before any publication
1. Public security contact address and whether `security.txt` is to be published (no `public/.well-known/security.txt` exists).
2. Vulnerability disclosure terms, response commitments, safe-harbour wording (legal).
3. Retention periods per data class and deletion SLA (no recorded policy; Neon history window is 6 h, not a retention policy).
4. Whether any AI provider will process customer data once enabled (currently not configured).
5. Vercel function region; Resend, Sentry and Clarity regions; Clarity masking configuration.
6. Whether production data ever reaches CI or Cloudflare R2; R2 backup usage.
7. Recovery objectives (RTO/RPO) and whether a restore has ever been rehearsed (a rehearsal is part of the Gate 2 owner request, not performed).
8. Production signing key provisioning (`ASYMMETRIC_*` absent): until the owner provisions it, evidence packs export as explicitly UNSIGNED.
9. Employee/contractor access model and MFA for the production platforms (not evidenced).

## E. Next internal drafts (each cites this file; none published)
Security overview, data-flow diagram and retention/deletion statement, access-control and tenant-isolation summary, incident-response and backup/recovery summaries derived from the reviewed runbooks, security questionnaire answers marked VERIFIED / OWNER_TO_CONFIRM / UNKNOWN, vulnerability disclosure policy and `security.txt` drafts with placeholder contact.
