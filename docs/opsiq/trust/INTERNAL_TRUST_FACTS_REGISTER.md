# OpsIQ trust facts register — INTERNAL DRAFT, public-safe edition (2026-12-12)

Single source that the trust-document drafts in `TRUST_DOCUMENT_DRAFTS.md` cite. **Not published. No legal commitment. No compliance, certification or assurance claim.**

**Public-repository rule (owner direction 2026-12-12).** This repository is public. It carries only what is safe to disclose: provider categories, control locations that are already public source, and the *topics* the owner must decide. Production configuration inventories (which variables or features are or are not configured, account/project/endpoint identifiers, operational gaps) are private evidence and are **not** recorded here. They belong in an owner-authorised private location, which the owner has not yet named; until then the detailed copy exists only outside source control and in earlier branch history (see FIRSTTRY_REUSE_REGISTER.md, public-disclosure row).

Rules: every fact has evidence (a public path or "owner to confirm"); unknown stays unknown; no secret values, no private-infrastructure identifiers, no exploit-relevant detail.

## A. Providers the product's code integrates with (from source; production enablement is private evidence)
| Provider | Purpose (evidence) | Data class it can receive |
|---|---|---|
| Vercel | Hosting, builds, web analytics (`@vercel/analytics`) | Request metadata |
| Neon | PostgreSQL system of record (`@neondatabase/serverless`) | All tenant data |
| Resend | Transactional email (`beta-invite-email.service.ts`) | Recipient email, name, message content |
| Sentry | Error tracking; traces off, `beforeSend` scrubber and free-text scrub (`src/infra/observability.ts`) | Scrubbed error events |
| Microsoft Clarity | Session analytics on eligible public routes, consent-gated (`src/lib/analytics/clarity-policy.ts`) | Pseudonymous browsing behaviour after consent |
| GitHub | Source, CI, scheduled jobs | Source; CI uses synthetic data |
| Cloudflare R2 | Optional encrypted backup objects (`privacy-erasure/r2-backup-domain.ts`) | Database backups |
| Anthropic / OpenAI, Stripe / Paddle, Intuit QuickBooks, Google OAuth | Referenced by code behind configuration | Only if enabled — owner to confirm per provider before any publication |

Region, retention and masking facts per provider: OWNER_TO_CONFIRM (not asserted here).

## B. Where control evidence lives (cite, never restate)
- **Tenant isolation / access control:** `src/lib/canonical-route-enforcement.ts` (verified workspace, capabilities, actor binding); `src/policies/capability-check.ts`; `owner-outcome-tenant-integrity.db.test.ts`, `owner-outcome-evidence-pack.db.test.ts` (cross-workspace and cross-business refusal through the real route).
- **Authentication:** `src/app/api/auth/login/route.ts` (bcrypt, timing equalisation, rate limit via `src/infra/rate-limit.ts`, httpOnly / secure / sameSite=lax session cookie).
- **Transport and browser hardening:** response headers in `next.config.ts`.
- **Audit and integrity:** `src/infra/audit.ts` hash-chained events; `GET /api/audit/integrity`; outcome-chain evidence pack and offline verifier (`scripts/verify-evidence-pack.mjs`).
- **Test-database safety:** `src/infra/test-database-guard.ts`.
- **Runbooks (currency unverified; engineering review required before customer-facing use):** `docs/INCIDENT_RESPONSE_GUIDE.md`, `docs/DATABASE_BACKUP_RECOVERY_RUNBOOK.md`, `docs/BACKUP_AND_RESTORE_GUIDE.md`, `docs/PRIVACY_REQUEST_RUNBOOK.md`, `docs/ROLLBACK_RUNBOOK.md`.

## C. Owner decisions required before any publication (topics only)
1. Public security contact and whether to publish `security.txt`.
2. Vulnerability-disclosure terms and safe-harbour wording (legal review).
3. Retention periods per data class and the deletion service level.
4. Whether any AI provider will process customer data once enabled.
5. Provider regions and per-provider data-protection settings.
6. Recovery objectives to be committed externally (the runbook's figures are internal estimates).
7. Evidence-pack signing: key provisioning and out-of-band publication of the key fingerprint.
8. Staff and contractor access model for production platforms.
9. Breach-notification commitments and any customer DPA (legal review).
