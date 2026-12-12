# OpsIQ trust documentation — INTERNAL DRAFTS (2026-12-12)

**Status: draft for owner and legal review. Not published, not deployed, no legal or contractual commitment, no compliance, certification or assurance claim.** Facts come from `INTERNAL_TRUST_FACTS_REGISTER.md` and the existing runbooks, which are cited rather than restated. Anything not evidenced is marked `OWNER_TO_CONFIRM` or `UNKNOWN`. Any DPA requires legal review before adoption. Production configuration detail is deliberately absent (public repository).

## 1. Security overview (draft)
OpsIQ is multi-tenant. Each request is bound to a verified workspace and actor, checked against a central capability policy on the server (never in UI), and every meaningful change writes an audit event. Evidence: register §B.
- **Authentication:** passwords stored as bcrypt hashes; login is rate-limited and equalises timing for unknown accounts; the session cookie is httpOnly, secure in production, sameSite=lax. Multi-factor authentication for OpsIQ user accounts: no implementation located by targeted search — OWNER_TO_CONFIRM.
- **Browser and transport hardening:** CSP, HSTS, X-Frame-Options DENY, nosniff, referrer and permissions policies (`next.config.ts`).
- **Audit:** append-only, hash-chained audit events with an authenticated integrity-check endpoint.
- **Data minimisation in telemetry:** error reports are scrubbed; session analytics are consent-gated.
- **Exportable evidence:** a customer can download a scoped, actor-pseudonymised evidence file for one decision-to-outcome chain and verify it offline with a Node-only script. It proves the file is intact and who holds the signing key (when a key fingerprint is obtained separately). It does **not** prove recorded facts are true and does not include task detail, proof attachments or audit history.

## 2. Data flow and subprocessors (draft)
Customer data enters through the authenticated web application and API, is stored in a PostgreSQL database, and is processed by the providers listed in register §A for the stated purposes only. Product telemetry goes to the error-tracking and (with consent) analytics providers. Subprocessor list for publication: derive from register §A after the owner confirms which are enabled; regions UNKNOWN until confirmed.

## 3. Retention and deletion (draft)
- **Retention periods per data class:** OWNER_TO_DEFINE (no recorded policy exists; do not publish a number).
- **Backups:** scheduled database backup artifacts are kept 35 days by the CI artifact setting; point-in-time history depends on the database plan (`DATABASE_BACKUP_RECOVERY_RUNBOOK.md` §3).
- **Deletion:** requests are received through the privacy-request intake and fulfilled by an authorised engineer following `PRIVACY_REQUEST_RUNBOOK.md` §3b; there is no self-service cascade deletion. Audit rows are preserved unless a separately authorised legal erasure decision says otherwise. A customer-visible deletion receipt does not exist yet (roadmap, gated on the owner's retention policy).

## 4. Access control and tenant isolation (draft)
Server-side capability checks (`capability-check.ts`) and workspace enforcement on every protected route; cross-workspace and cross-business requests return a uniform not-found. Evidence: register §B, including real-database tests through the production route. Internal staff access to production platforms and MFA there: OWNER_TO_CONFIRM.

## 5. Incident response (draft summary)
Existing guide defines four severities (P0 critical to P3 low), a 0–5 minute first-response procedure (receive alert, declare, diagnose, quick fix or rollback) and escalation. Source: `docs/INCIDENT_RESPONSE_GUIDE.md` (currency UNVERIFIED). Customer-notification timelines and contacts: UNKNOWN — legal and owner decision; no timeline may be published until set.

## 6. Backup and recovery (draft summary)
Two independent mechanisms: provider point-in-time restore, and scheduled logical backups for provider-level loss or older recovery points. The runbook records internal RPO/RTO estimates per scenario and documents a restore verified against a real backup artifact on 2026-08-29. These are internal estimates, not commitments; whether a rehearsal has been repeated since is UNKNOWN. Source: `DATABASE_BACKUP_RECOVERY_RUNBOOK.md` §§1–3, 5–6.

## 7. Security questionnaire starter answers
`V` = verified from cited source; `C` = OWNER_TO_CONFIRM; `U` = UNKNOWN.
| Question | Answer | Basis |
|---|---|---|
| Data stored in a managed relational database with tenant scoping? | Yes | V — schema and enforcement |
| Passwords hashed with a slow salted hash? | Yes (bcrypt) | V — login route |
| Brute-force protection on login? | Yes (rate limit) | V — login route |
| Session cookies httpOnly / secure / sameSite? | Yes / production / lax | V |
| TLS and security headers? | HSTS, CSP, frame, nosniff, referrer | V — `next.config.ts` |
| Audit logging of material changes with tamper evidence? | Yes (hash chain, integrity endpoint) | V |
| MFA for customer users? | Not located | C |
| Encryption at rest / key management? | Provider-level | C |
| Subprocessor list and regions? | See register §A | C |
| Retention schedule? | Not yet defined | U |
| Data deletion on request? | Manual, engineer-run | V — runbook |
| Backup frequency / recovery objectives? | Daily logical backups; internal estimates | V runbook / C commitment |
| Incident response plan and breach notification SLA? | Plan exists; SLA not set | V / U |
| Penetration test or third-party audit? | None claimed | U |
| SOC 2 / ISO 27001 / similar? | **No such claim is made** | — |
| Staff access control to production? | — | C |
| Vulnerability disclosure programme? | Draft only (§8) | U |

## 8. Vulnerability disclosure policy (draft, requires legal review)
> To report a suspected vulnerability, contact **[SECURITY_CONTACT — owner to supply]**. Please include affected URL or component, steps to reproduce and impact, and do not access other customers' data, degrade service or publicly disclose details before we have had a reasonable chance to respond. We will acknowledge receipt within **[period — owner to set]** and keep you informed. **[Safe-harbour wording — legal to supply.]** This policy creates no bounty and no contractual obligation unless counsel states otherwise.

## 9. `security.txt` draft (not placed in `public/.well-known/`)
```
Contact: mailto:[SECURITY_CONTACT]
Expires: [date <= 1 year from publication]
Preferred-Languages: en
Policy: [URL of the published disclosure policy]
```
Publishing this file is an owner decision (register §C item 1).
