# Private, encrypted Production backup (Cloudflare R2) — runbook

Status: DRAFT, branch-only. Stacked on PR #642 (`claude/qbo-backup-gate`), itself unmerged.
Nothing in this document or the code it describes has been provisioned, enabled, or run against
Production. `FIRST_LIVE_BACKUP_AUTHORIZED=NO`.

## What this replaces

`scheduled-backup.yml` (whole-database `pg_dump` → gzip → GitHub Actions artifact) is
`disabled_manually` and stays that way. This runbook's workflows
(`scheduled-backup-r2.yml`, `restore-rehearsal-r2.yml`) are a **new, separate** backup path:
Production Neon → `pg_dump` → `gzip` → **client-side `age` encryption** → private Cloudflare R2
bucket. GitHub never receives the dump payload in any form (no artifact, no release, no repo
file, no log).

## Design summary (see the scripts/workflows themselves for full detail)

- `scripts/backup-qbo-gate.sh` (from #642, called unmodified) runs **first**. Uncertain = block,
  always, before `pg_dump` or anything downstream even starts.
- `scripts/backup-database-r2.sh`: `pg_dump | gzip | age` streamed directly to the final encrypted
  file (`opsiq_backup_<timestamp>_<unique-suffix>.sql.gz.age`, where `<unique-suffix>` is
  `GITHUB_RUN_ID` when present, else a random hex value — never customer data, a DB host/username,
  or a secret, and always present so two runs starting in the same second cannot collide); no
  plaintext SQL and no unencrypted gzip ever touch disk. SHA-256 over the encrypted object.
  Uploads the encrypted object + checksum + a non-sensitive manifest to R2 using
  `aws s3api put-object --if-none-match '*'` (Cloudflare-confirmed conditional-write support —
  create-once, overwrite-proof: a second write to an existing key is rejected by R2 itself with
  `412 PreconditionFailed`, not by a racy check in this script). Verifies the upload via `HEAD`
  only, for all three objects including the manifest (never downloads to verify). Secure
  `mktemp -d` workdir with an `EXIT` trap that removes everything, on success, on failure, or on
  cancellation.
- `scripts/restore-database-r2.sh`: R2 download → checksum verification (of the ciphertext as
  downloaded) → `age` decrypt → hands off to the **existing, unmodified**
  `scripts/restore-database.sh`, whose own `assert-restore-target.mjs` preflight is the single
  authoritative target check (refuses anything but a proven local-loopback or approved-staging
  target; this script does not duplicate or weaken it).
- Two independent GitHub Environments (designed here, **not created by this PR**):
  - `backup-write`: Production DB backup credential, R2 **Object Read & Write** token scoped to
    one bucket, the **AGE PUBLIC recipient**, and `MANIFEST_SIGNING_KEY` (manifest HMAC signing).
    Never holds the AGE private identity, the bucket-configuration (Bucket Lock) credential, or
    `ERASURE_LEDGER_SIGNING_KEY` — the scheduled writer can never decrypt anything it has ever
    uploaded, edit the Bucket Lock, or forge an erasure-ledger record.
  - `backup-recovery`: an R2 **read-only** credential ONLY (amended, F-PRIVATE-KEY-CUSTODY: the AGE
    private identities are **not** stored in GitHub at all). Used by `restore-rehearsal-r2.yml`, which
    verifies the stored **ciphertext** (checksum + age header with >= 2 recipient stanzas) and decrypts
    nothing. Designed to require manual reviewer approval before a job in this environment runs.
- A 7-day **Bucket Lock** on the `backups/` prefix (owner-decided, `BUCKET_LOCK_DECISION=USE` —
  see below) sits underneath the unchanged 35-day lifecycle: the most recent 7 days of backups are
  immutable against the writer credential, in addition to the create-once overwrite protection
  above. Configured and verified entirely outside any GitHub Environment (see the provisioning
  steps below) — never via a credential this repo's CI ever holds.
- A **post-backup erasure ledger** (`erasure-ledger/` prefix, separate credential and signing key
  from `backup-write`; `src/services/privacy-erasure/erasure-ledger.ts`,
  `scripts/privacy/append-erasure-ledger.ts`/`verify-erasure-ledger.ts`) records every erasure
  event outside the database and outside any backup, so a future restore of an older backup can
  know which erasures happened after it.
- No `schedule:` trigger yet on either new workflow — `workflow_dispatch` only, until the owner
  provisioning steps below are complete and a supervised first backup + restore rehearsal has
  passed.

## Owner provisioning steps (not done by this PR — exact order)

No step below has been executed. This is a code/proof mission only.

1. **Create the private R2 bucket.** Cloudflare dashboard → R2 → Create bucket. Leave it private
   (the default): no `r2.dev` public URL, no custom public domain, no anonymous access.
2. **Verify public access is disabled.** Bucket → Settings → confirm "Public Access" is off and no
   custom domain is attached.
3. **Configure the 35-day lifecycle rule** (`TOTAL_RETENTION_DAYS=35`, unchanged): expire objects
   after 35 days, and expire incomplete multipart uploads promptly. Scope the rule to the shared
   `backups/` prefix (not to a single suffix): the encrypted backup (`.sql.gz.age`), its checksum
   sidecar (`.sha256`), and the manifest (`.manifest.json`) all share that one prefix, so a single
   prefix-scoped rule covers all three with no orphaned object type.
   `RETENTION_SCOPE_ALL_BACKUP_OBJECTS=YES` by construction. Do **not** scope this rule to
   `erasure-ledger/` (step 8) — that prefix is governance infrastructure, not backup payload, and
   is not subject to this 35-day decision.
4. **Configure BOTH Bucket Lock rules**, exactly as declared in `scripts/r2-bucket-lock-config.json`:
   (a) `BUCKET_LOCK_DECISION=USE`, owner-decided: id `backups-7day-immutability-window`, prefix
   `backups/`, Age condition, `maxAgeSeconds: 604800`; (b) id
   `erasure-ledger-indefinite-immutability`, prefix `erasure-ledger/`, **Indefinite** condition
   (never expires) — this second rule closes a real gap found during review: without it, a
   credential holding only `erasure-ledger/` write/delete access could silently delete the most
   recent ledger record(s), and the remaining chain would still validate as clean. Use a
   Cloudflare API token (or the dashboard) with bucket-configuration-edit permission — never an
   S3-compatible object token, and never a credential later placed in `backup-write`,
   `backup-recovery`, or wherever the erasure-ledger tools run (step 8 below).
5. **Independently verify both locks**, before relying on either, using a *separate*
   bucket-configuration-**read** credential (ideally distinct from the edit credential used in
   step 4) and `scripts/verify-r2-bucket-lock-config.ts` (`CLOUDFLARE_API_TOKEN`,
   `CLOUDFLARE_ACCOUNT_ID`, `R2_BUCKET` env vars) — run from the owner's own machine, **never**
   from CI. Confirm `BUCKET_LOCK_DRIFT_DETECTION` reports no drift against the as-code file.
6. **Create the writer and recovery R2 API tokens**: a bucket-scoped "Object Read & Write" token
   for `backup-write` (record Access Key ID / Secret Access Key and the R2 S3-compatible endpoint,
   `https://<account-id>.r2.cloudflarestorage.com`), and a **separate**, bucket-scoped
   "Object Read only" token for `backup-recovery`. Neither is the bucket-configuration token from
   step 4/5 — the S3-compatible object API cannot reach the bucket-configuration REST API at all
   (`WRITER_CAN_EDIT_BUCKET_LOCK=NO`, structurally).
7. **Generate TWO independent `age` keypairs offline** (primary + escrow; see "Key custody" below) (e.g. `age-keygen -o production-backup-identity.key`), on
   a machine that is not this CI system. Record the public recipient line it prints (`age1...`) —
   this is **not secret**.
8. **Create the erasure-ledger trust material**: generate `ERASURE_LEDGER_SIGNING_KEY` (32+
   random characters, e.g. `openssl rand -hex 32`) and a **separate**, bucket-scoped
   "Object Read & Write" R2 token for `ERASURE_LEDGER_ACCESS_KEY_ID`/`ERASURE_LEDGER_SECRET_ACCESS_KEY`
   — distinct from `backup-write`'s token (see `scripts/privacy/append-erasure-ledger.ts`). The
   ledger lives under the `erasure-ledger/` prefix of the **same** bucket (a separate bucket is
   also acceptable and gives stronger isolation, since R2 tokens are bucket-scoped, not
   prefix-scoped — this is a genuine, documented limitation, not an oversight; see the closure
   doc's failure model).
9. **Verify credential separation** before storing anything: `MANIFEST_SIGNING_KEY` (backup
   manifest signing, #647), `ERASURE_LEDGER_SIGNING_KEY` (step 8), the writer R2 token, the
   recovery R2 token, and the erasure-ledger R2 token must be five genuinely distinct secret
   values — confirm none were accidentally reused before proceeding. Store: `backup-write` gets
   secret `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY`, secret `MANIFEST_SIGNING_KEY`, variable
   `R2_ENDPOINT`, variable `R2_BUCKET`, variables `AGE_RECIPIENT` **and** `AGE_ESCROW_RECIPIENT`
   (both PUBLIC), and secret `BACKUP_DATABASE_URL` — the **dedicated read-only `opsiq_backup` role**
   (see "Backup database role" below), **never** the schema-owner `PRODUCTION_DATABASE_URL`.
   `backup-recovery` gets secret `R2_READONLY_ACCESS_KEY_ID`/`R2_READONLY_SECRET_ACCESS_KEY` plus the
   same `R2_ENDPOINT`/`R2_BUCKET` variables. **No AGE private identity is ever stored in GitHub.** `ERASURE_LEDGER_SIGNING_KEY` and the
   erasure-ledger R2 token are stored only where the owner runs `append-erasure-ledger.ts`/
   `verify-erasure-ledger.ts` — **never** in `backup-write` or `backup-recovery`.
10. **Execute a supervised first backup**: manually dispatch `scheduled-backup-r2.yml` and watch
    it run. Confirm the Summary step's printed object name, and confirm in the Cloudflare
    dashboard that exactly one new object (plus its checksum and manifest) exists in the bucket.
11. **Execute a supervised restore proof, LOCALLY** (see "Local restore" below): dispatch
    `restore-rehearsal-r2.yml` with that object's name to verify the ciphertext in GitHub
    (`CIPHERTEXT_VERIFIED ... recipient_stanzas=2`), then restore it on your own machine into a
    disposable loopback database, then run the erasure reconciliation gate. Do not enable a
    `schedule:` until both have passed.
12. **Hostile delete/overwrite test against a disposable, non-Production object, while locked, if
    safe to do so**: upload a throwaway test object under `backups/` (not a real backup), confirm
    it is immediately locked, and confirm a direct delete/overwrite attempt against it with the
    writer token fails with `ObjectLockedByBucketPolicy` — proving `LOCKED_DELETE_REFUSED`/
    `LOCKED_OVERWRITE_REFUSED` against the real provider, not only the fake-provider simulation in
    this repo's tests. Delete the throwaway object only after its own lock expires (do not attempt
    to force it).
13. **Verify lock drift** once more after steps 10-12 (re-run `verify-r2-bucket-lock-config.ts`) —
    confirm nothing in the rehearsal/hostile-test steps altered the live configuration.
14. **Only then**, in a separate, owner-authorized change, consider adding a `schedule:` trigger to
    `scheduled-backup-r2.yml` (same cadence as the disabled workflow, `17 6 * * *`, or a cadence
    the owner chooses) to re-enable automated backups.

Every step above requires owner action; this PR/mission executes none of them (`PROVIDER_BUCKET_LOCK_CONFIGURED=NO`,
`R2_RESOURCES_CREATED=NO`).

## Bucket Lock decision: USE, 7-day window (owner decision — supersedes the history below)

**Current state, authoritative:** `BUCKET_LOCK_DECISION=USE`, `BUCKET_LOCK_PREFIX=backups/`,
`BUCKET_LOCK_MAX_AGE_SECONDS=604800` (7 days), layered under the unchanged 35-day ordinary
lifecycle (step 4 above). Full reasoning, the prior `DO_NOT_USE` analysis this reconciles with
(not silently reverses), the residual risk the owner has explicitly accepted, and the full
provider-fact citations live in
`docs/opsiq/product/R2_BACKUP_AVAILABILITY_ERASURE_CLOSURE.md` (sections 1-3) — this section only
states the current decision so this runbook never contradicts it. **Do not re-derive or restate
the Bucket Lock decision anywhere else; treat the closure doc as the single source of truth and
link to it.**

Two earlier analyses are kept below **only as historical record**, each now superseded:

<details>
<summary>Historical: original "why no Bucket Lock" rationale (#647) — superseded</summary>

OpsIQ's Intuit secure-delete model (`docs/opsiq/product/QBO_ERASURE_DESIGN.md`) may require a
recoverable copy — including a backup — to be deletable early, as part of an erasure incident or
the governed erasure process's own backup-domain attestation. A retention lock that prevents
deletion before its own expiry would make that secure deletion step impossible to complete until
the lock expires, which is incompatible with "uncertain = block" for privacy requests. Ordinary
lifecycle-based expiry (step 3 above) achieves the retention goal (35 days) without that conflict.

*(Superseded: the R2_BACKUPS structural proof — a correctly-functioning #642 gate makes an R2
backup structurally incapable of containing QBO data — removes the normal-case version of this
conflict; see the closure doc for the residual edge case the owner has now explicitly accepted.)*
</details>

<details>
<summary>Historical: "re-evaluated" DO_NOT_USE analysis (prior R2 hardening pass) — superseded</summary>

`BUCKET_LOCK_DECISION=DO_NOT_USE` was the conclusion of a re-check against Cloudflare's Bucket
Lock documentation: locks have no admin-bypass or early-release path once active, which strengthens
rather than weakens the original conflict with "uncertain = block" governed erasure. Five
sub-questions (A-E) were reasoned through; (C) a lock conflicts with QBO erasure attestation if
ever needed (e.g. the gate being bypassed); (D) a shorter lock does not cleanly resolve this,
only shrinks the window.

*(Superseded: the owner has since reviewed this exact analysis — including the gate-bypass
residual risk named in (C)/(D) — and explicitly chosen to accept a bounded 7-day version of it in
exchange for real ransomware/credential-theft protection. See the closure doc section 3 for the
full, reconciled reasoning.)*
</details>

## Threat model: writer-credential compromise (partially resolved — see closure doc)

`WRITER_CREDENTIAL_COMPROMISE_CAN_DELETE=NO, for backups younger than 7 days` (protected by the
now-decided Bucket Lock) `; YES, for backups 7-35 days old` (retained by lifecycle but no longer
lock-protected — stated honestly, not overclaimed). Cloudflare's R2 API token permission tiers are
only "Object Read & Write" and "Object Read only"; there is still no write-without-delete tier, so
this remains the mechanism by which a compromised writer credential could delete an unlocked
object.

`WRITER_CREDENTIAL_COMPROMISE_CAN_OVERWRITE=NO`, unconditionally: the create-once upload mechanism
(`aws s3api put-object --if-none-match '*'`, see `backup-database-r2.sh`) makes R2 itself reject
any write to an already-existing key with `412 PreconditionFailed`, independent of the Bucket Lock
decision.

`BACKUP_AVAILABILITY_PROTECTION=PASS` (for the 7-day immutable window; **not** for the full 35-day
retention — see the closure doc's failure-model table for every compromise scenario Bucket Lock
does and does not protect against, including administrative compromise, which no token-tier
change or lock can ever cover).

## R2 endpoint policy

`R2_ENDPOINT_POLICY=DEFAULT_ONLY`. Cloudflare documents jurisdiction-specific endpoints
(`https://<account-id>.eu.r2.cloudflarestorage.com`, `...fedramp...`) for EU and FedRAMP data
residency, immutable once a bucket is created. OpsIQ has no stated data-residency requirement in
any existing doc, and FedRAMP access additionally requires an Enterprise Cloudflare plan this repo
has no evidence of. The scripts' existing `R2_ENDPOINT` regex
(`^https://[a-z0-9]+\.r2\.cloudflarestorage\.com/?$`) therefore intentionally accepts only the
default-jurisdiction endpoint and rejects jurisdiction-suffixed hostnames; this is current policy,
not an oversight. If the owner later adopts a data-residency requirement, that is a new,
owner-authorized change to the endpoint regex in both `backup-database-r2.sh` and
`restore-database-r2.sh`, not a change made silently alongside unrelated hardening.

## R2 erasure-domain integration

`R2_ERASURE_DOMAIN_INTEGRATED=YES`. `docs/opsiq/product/QBO_ERASURE_DESIGN.md`'s external-retention
domain table now includes an `R2_BACKUPS` row, wired into `src/services/privacy-erasure/deletion-domains.ts`
and `scripts/privacy/qbo-erasure.ts` (`--r2-backups-status`), additionally gated by the post-backup
erasure ledger's own integrity (`--erasure-ledger-status`, `GLOBAL_SECURE_DELETE_LEDGER_GATED=YES`
— see the closure doc sections 6-7). A `GLOBAL_SECURE_DELETE=COMPLETE` attestation now cannot be
produced while any R2 backup object is unverifiable/unclassifiable, or while the erasure ledger
itself is unavailable or fails integrity validation.

## Large-backup / multipart limitation (stated, not silently absorbed)

`MULTIPART_BACKUP_SAFE=FAIL_CLOSED_NOT_SUPPORTED`. The create-once upload mechanism
(`aws s3api put-object --if-none-match '*'`) is a single, non-multipart PUT. Cloudflare's own R2
multipart-upload documentation states single-PUT uploads are capped at 5 GiB; multipart uploads
(needed above that size) do not carry the same simple, Cloudflare-confirmed conditional-write
guarantee this design relies on. If the encrypted backup ever exceeds 5 GiB, the upload fails
closed (a non-zero `aws` exit under `set -euo pipefail` aborts the script before any partial or
unprotected upload completes) rather than silently falling back to an unprotected multipart
upload. Do not "fix" that failure by reverting to the higher-level `aws s3 cp` (which
auto-multiparts transparently) without an explicit, owner-reviewed design change: that would
silently drop create-once protection for exactly the backups large enough to need it most.

## First live backup is not authorized by this document

Even once the code is green and reviewed, do not create the real bucket, create real credentials,
add live secrets, enable the schedule, or dispatch a Production backup until: the `opsiq_app`
24-hour observation window has closed, the #642 merge decision has been made by the owner, this
PR chain (#647/#655 and this closure) has been hostile-audited and has green CI at an exact head
SHA, and the owner has personally completed all 14 provisioning steps above — including
configuring and independently verifying the 7-day Bucket Lock (steps 4-5) and the erasure-ledger
trust material (steps 8-9). `R2_ERASURE_DOMAIN_INTEGRATED=YES` in code; `PROVIDER_BUCKET_LOCK_CONFIGURED=NO`
and `R2_RESOURCES_CREATED=NO` remain true until the owner actually performs the steps above —
code readiness is not the same as live provisioning.


## Key custody, backup database role, and local restore (supersedes the earlier "AGE_PRIVATE_IDENTITY in `backup-recovery`" design)

Added by the recovery-readiness closure. Each item below is implemented and tested in this branch;
none of it provisions anything or touches Production — every step that does is an owner action.

### Key custody (two independent keys, neither in GitHub)
- `scripts/backup-database-r2.sh` encrypts every backup to **two** age recipients: `AGE_RECIPIENT`
  (primary) and `AGE_ESCROW_RECIPIENT` (independent escrow). It refuses a missing, malformed or
  duplicate escrow recipient, and refuses to store any object whose age **header** carries fewer than
  two recipient stanzas (`ESCROW_RECIPIENTS_VERIFIED=2`).
- **Primary identity**: generated offline on the operator's machine (`age-keygen`), protected with a
  passphrase (`age-keygen | age -p -o primary.key.age`), backed up by the operator's own means.
- **Escrow identity**: generated on a *different* device, printed/exported to offline media (paper
  or an encrypted USB), stored in a *different physical location* (e.g. a safe), together with the
  Cloudflare account recovery codes and the R2 read-only credential. Not in GitHub, not in a password
  manager that syncs to the same account as the MacBook.
- **Loss matrix**: MacBook lost → escrow decrypts. GitHub account lost → bucket + escrow + offline R2
  credential still recover. Both identities lost → the backups are unrecoverable by design; this is
  the accepted residual, so test the escrow key at least annually (decrypt the latest backup locally).
- GitHub never holds a private identity: `restore-database-r2.sh` **refuses to run on a GitHub
  Actions runner**, and `restore-rehearsal-r2.yml` decrypts nothing.

### Backup database role (least privilege)
- `scripts/backup/opsiq-backup-role.sql` creates `opsiq_backup`: LOGIN, `pg_read_all_data` only, no
  superuser/createdb/createrole/replication/bypassrls, connection limit 2, read-only default,
  60s idle-in-transaction timeout. Owner action, with approval: apply with the owner login, set the
  password with `\password opsiq_backup`, store the **direct** (non-pooler) URL as `BACKUP_DATABASE_URL`
  in `backup-write`. Rollback: `DROP OWNED BY opsiq_backup; DROP ROLE opsiq_backup;`.
- `scripts/backup-credential-check.sh` (run by the workflow before every backup, and by hand before
  the first one) proves — printing counts and booleans only — that the credential can read every table
  and sequence, can dump the schema, and cannot write, create or administer anything. It classifies a
  failure as `AUTH_FAILED | PRIVILEGE_DENIED | CONNECT_FAILED | OTHER` without printing raw error
  text, so the next failure's cause is recorded (the 2026-10-28 failure's was lost with its artifact).

### Local restore (never on GitHub; loopback database only)
1. Download the encrypted object and its `.sha256` from R2 with the **read-only** credential into a
   directory, e.g. `aws s3 cp s3://<bucket>/backups/<object> <dir>/ --endpoint-url <endpoint>` (same for `.sha256`).
2. Start a disposable local Postgres (e.g. a `postgres:16`/`postgres:18` container on loopback) and
   create an empty database.
3. `OPSIQ_DB_TARGET=local DATABASE_URL=postgresql://…@localhost:…/<empty-db> AGE_IDENTITY_FILE=<identity file>
   RESTORE_SOURCE_DIR=<dir> bash scripts/restore-database-r2.sh <object>` — checksum is verified before
   decryption; `restore-database.sh` independently refuses any non-loopback/non-approved target.
4. The script ends with `RESTORE_SERVICEABLE=NO_UNTIL_ERASURE_RECONCILED`: **the copy is quarantined.**

#### Running the local restore on a MacBook (stock macOS)

`scripts/restore-database.sh` (called by `restore-database-r2.sh`) is portable: SHA-256 uses `sha256sum` or
`shasum -a 256`, and the restored-database name, query suffix and row count use POSIX tools only (no `grep -P`).
It runs on the stock macOS bash 3.2 with no GNU coreutils/grep. Requirements: `age`, `psql` and `pg_dump` whose
**major version equals the recovery database's major (18 for Production)** — e.g. `brew install age postgresql@18` and put
`$(brew --prefix postgresql@18)/bin` first on `PATH`; and a disposable loopback PostgreSQL 18 (Docker Desktop:
`docker run --rm -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=<throwaway> postgres:18`).
Native-macOS proof: run `npx vitest run src/__tests__/scripts/restore-database-portability.test.ts` on the Mac (it uses
the Mac's real tools). CI proves Linux only (PostgreSQL 18 client+server pair and a simulated stock-macOS tool
environment); it cannot prove a native macOS run.

### Post-erasure reconciliation (what lifts the quarantine)
`ERASURE_LEDGER_SIGNING_KEY=… RESTORED_DATABASE_URL=<loopback restored copy> npx tsx scripts/privacy/verify-erasure-ledger.ts
--ledger-dir <local copy of erasure-ledger/> --backup-timestamp <manifest timestamp_utc> [--reconciled-event-ids id,id]`
- Chain invalid or unreadable → `INVALID`/`UNAVAILABLE`, exit 1 (uncertain = block).
- Any erasure completed after the backup that is not in `--reconciled-event-ids` → `PENDING_ERASURE …`,
  `RESTORE_PROMOTION=BLOCKED`, exit 1. Re-apply each one to the restored copy (`qbo-erasure.ts execute`
  for QBO scope) and list its event id; only then does it exit 0 with `RESTORE_PROMOTION=PROMOTABLE`.
- The restored copy's own `privacy_erasure_requests` tombstones are cross-checked against the ledger; a
  contradiction is BLOCKED.
- Nothing in this repo promotes a restore; a Production recovery workflow does not exist
  (`GOVERNED_PRODUCTION_RESTORE_WORKFLOW=DEFERRED`) and must be a separate, owner-approved change.

### Proof
`src/__tests__/ci-cd/backup-restore-local-proof.db.test.ts` drives all of the above against real
disposable databases with real `age`/`pg_dump`/`psql` (13 tests; skipped where `age` is not installed —
the CI DB job does not ship it, so it is a local/owner-run proof): role provisioning from the real SQL,
credential-check pass/fail matrix, backup as `opsiq_backup` with two recipients, restore with EITHER
identity alone producing identical per-table row counts and content digests, wrong key / tampered
ciphertext / production target all refused, and every reconciliation outcome above.

## Recovery strategy reconciliation and remediation preparation (2027-01-01, owner-authorised preparation only)

Owner direction 2027-01-02: **alternative A adopted for initial pilot planning** (Production QuickBooks stays disabled; QuickBooks remains in the permanent OpsIQ scope and this does not authorise pilot commencement). **No deletion is authorised: the existing Neon snapshots, the archived restore-proof branch and all potentially recoverable material are preserved.** The pre-QuickBooks deletion step below is a future gate that applies only if Production QuickBooks is ever enabled, and needs its own authorisation then.

Status: PREPARATION. Nothing here changes Production, retention, snapshots, credentials or workflows. Database recoverability stays a **critical release blocker** until a timed, representative, independently witnessed recovery succeeds. Engineering acceptance targets (adopted, UNPROVEN): **RPO 24 hours, RTO 4 hours**.

### 1. Observed facts (control-plane metadata and run history only; no business record read)

- Production Neon project `patient-lake-61323111` (plan `launch_v3`), branch `production`, ~86 MB logical. `history_retention_seconds=21600` (6 h). Two manual snapshots (`pre-main-batch-2026-11-22`, `gate2-pre-migration-2026-12-19`). No automatic snapshot schedule. One archived restore-proof branch. Latest independently verified recoverable timestamp: **none**.
- Legacy `scheduled-backup.yml` was last successful on 2026-10-27, failed on 2026-10-28 (pg_dump exited within about 0.4 s of starting; the script hides pg_dump's stderr, so the cause is NOT determinable from the retained log) and was disabled manually on 2026-10-28. **The QBO gate was not the cause of that failure**: the gate (#642) reached main on 2026-11-13, after the failure and the disablement; the failed run's commit does not contain it. Earlier text that presents the disablement as a gate decision describes the later rationale, not the cause.
- `scheduled-backup-r2.yml` has one run (2026-11-17, preflight failed: no `backup-write` configuration). `restore-rehearsal.yml` (legacy, artifact-based) still runs monthly and fails by design; it should be retired when the R2 rehearsal is scheduled.

### 2. Reconciling the owner decisions (each stays in force)

| Owner decision | Effect on the recovery strategy |
| --- | --- |
| Neon history-retention target **0 s** for Production (QBO_ERASURE_DESIGN.md, D3) | The proposed increase to the plan maximum is **withdrawn**. It is not authorised and is incompatible with D3 once Production QuickBooks is enabled. If the owner ever wants a longer window while Production holds no QuickBooks data, it is a temporary state with a hard exit gate: set back to 0 and verified (API reports 0; a restore point before the change timestamp is refused) **before** the first Production QuickBooks connection. |
| No Production snapshot or branch may hold erased QuickBooks data; D3 step 2 requires none to exist before QBO enablement | The two existing snapshots and the archived restore-proof branch must be **deleted before the first Production QuickBooks connection** (each is its own deletion domain). That deletion is destructive and needs its own authorisation; it is listed, not done. **Neon automatic snapshot schedules are not adopted** while D3 stands: scheduled snapshots (35-day maximum, 100 manual snapshots included on paid plans, storage billed at $0.09/GB-month per Neon documentation) would create exactly the deletion domain D3 forbids once QBO data exists. |
| Option B: no whole-database dump while Production holds QuickBooks data (fail-closed gate) | The gate applies equally to the R2 path. Provisioning R2 does not make Production backup-able once QBO data exists. |
| 7-day Bucket Lock on `backups/`, 35-day lifecycle, indefinite lock on `erasure-ledger/` | Unchanged. Not altered by this preparation. |
| Crypto-erasure rejected for V1 (revisit if backup retention cannot be bounded) | Not triggered: R2 backups are bounded at 35 days. |

**Resulting state matrix.**

| Production state | Recovery that is policy-compliant today | Gap |
| --- | --- | --- |
| No QuickBooks data (pre-QBO pilot; expected today, UNVERIFIED because checking means reading Production) | Encrypted R2 backup (gate ALLOWs), offline-keyed restore, erasure-ledger reconciliation on restore. Optional temporary Neon history window only by separate authorisation and only until the D3 exit gate. | R2 not provisioned; no supervised first backup; no real restore; no schedule. RPO/RTO unproven. |
| QuickBooks data present or `PRODUCTION_QBO_ENABLED` not empty/`false` | **None.** Gate blocks every dump; D3 removes PITR and snapshots. | Production is unrecoverable by design. A raw `qbo_*` exclusion is insufficient because Intuit-derived values sit in Finance, Cashflow, audit payloads, diagnoses, decisions and budgets. |

**Policy-compliant alternatives for the QuickBooks-present state (owner decision; none implemented):**

- **A (recommended; no policy change, no new code).** Keep Production QuickBooks disabled for the owner pilot until a QuickBooks-compatible recovery design is accepted; QuickBooks stays sandbox-only. Recoverability for the pilot then rests on the R2 path above. This is consistent with RELEASE_HOLD.
- **B (engineering, needs owner sign-off).** Workspace-scoped backup: dump only tenants with no QuickBooks connection and no QuickBooks-derived rows, using the existing QBO derived-family classification (direct DB fixtures already enumerate every derived family; an unregistered reference is a blocker). QuickBooks-connected tenants remain unrecoverable by backup. New tooling; must keep the gate as the default-deny control.
- **C (policy decision plus processor/Intuit terms).** Permit QuickBooks-containing encrypted backups bounded at 35 days and rely on the erasure ledger replayed at restore. The 7-day Bucket Lock makes early deletion impossible, so erasure latency and Intuit's "securely delete on request" wording must be accepted in writing first. Not recommended without that.
- **D (policy reversal).** A short Neon history window with processor terms. Contradicts D3; not recommended.
- **Not acceptable:** bypassing or loosening the gate, excluding only `qbo_*` tables, or treating encryption alone as satisfying erasure.

### 3. Cost and entitlement assessment (documentation-derived; plan charges are UNVERIFIED)

- **Neon (`launch_v3`)**: history window default 1 day and maximum 7 days on Launch (Production is deliberately set lower at 6 h); 100 manual snapshots included; scheduled snapshots do not count toward that limit, are kept at most 35 days, storage $0.09/GB-month. For ~86 MB, even a full-size copy per day for 35 days is about 3 GB, roughly $0.27/month at the documented rate (an upper-bound estimate; snapshots are incremental). Not adopted now (see above), so **$0 proposed**.
- **Cloudflare R2**: free tier 10 GB-month storage, 1 M Class A and 10 M Class B operations per month, egress free, Bucket Lock available. A daily backup at 35-day retention is under about 1.1 GB even at 30 MB per object (the synthetic rehearsal measured 5.7 MB for 103 MB logical, but real data compresses less) and a few hundred operations per month, so it fits the free allowances **if** the owner's Cloudflare account has R2 enabled on an allowed plan. Whether R2 is enabled, whether a payment method is required to enable it, and any overage are **UNVERIFIED** (this session has no Cloudflare access and must not hold one). Standard storage pricing rises to $0.0185/GB-month on 2027-03-15 for existing pay-as-you-go accounts; irrelevant inside the free tier. **No expenditure is authorised or incurred; provisioning must not proceed unless the owner confirms the free allowances in the Cloudflare dashboard.**
- **GitHub**: the watchdog and rehearsal workflows use standard runner minutes (a few minutes per month); the repository is public.

### 4. Prepared in this change (no activation)

- `scripts/lib/backup-health.mjs`, `scripts/backup/backup-watchdog.mjs` and `.github/workflows/backup-watchdog.yml`: missed-backup / failed-verification / disabled-workflow monitor that still reports when the backup workflow is disabled or unscheduled. Read-only (`actions: read`, `contents: read`), no secret, no environment, dispatch-only (no schedule until separately authorised; proposed every 6 h; WARN and FAIL both exit non-zero so a scheduled run emails the owner). It reports **three separate claims** and never lets one stand in for another: `BACKUP_WORKFLOW` (the latest production backup run succeeded), `BACKUP_INTEGRITY` (a production ciphertext verification, no decryption, succeeded within 35 days) and `RECOVERABILITY` (VERIFIED only while an owner attestation of a witnessed decrypt + restore + erasure reconcile, supplied through the repository variable `OPSIQ_RESTORE_ATTESTATION_AT`, is within 95 days; no workflow can establish this because the age identities are offline, so it is UNVERIFIED and the verdict at best WARN until the owner attests). **RPO versus retry window:** the 24 h recovery-point age is the breach threshold (`RPO_BREACHED`, FAIL); the 6 h retry window is an early warning that opens at 18 h (`BACKUP_LATE_RETRY_WINDOW`, WARN) so a missed run can be retried before the breach, and it never extends the 24 h threshold. **Production provenance:** only a run of the exact production workflow file on `main`, triggered by `schedule` or `workflow_dispatch`, from this repository (not a fork), whose head commit is an ancestor of `main` and whose real work step ("Run encrypted backup to R2" / "Download and verify the ciphertext") concluded `success` (not skipped) counts; branch, fork, other-workflow, skipped-step and unverifiable-ancestry successes are ignored and reported as `*_NON_PRODUCTION_SUCCESS_IGNORED`. A test binds the policy's job and step names to the real workflow files so a rename cannot blind the monitor. Known limits: the recovery point is approximated by the run's start time (the signed manifest timestamp is not readable from Actions); it runs on GitHub, so an outage or GitHub's auto-disabling of scheduled workflows after 60 days without repository activity can silence it; it cannot inspect R2 contents (the owner-run `verify-r2-backup-domain.ts` with a separate read-only R2 credential does that monthly). Tests: `src/__tests__/ci-cd/backup-watchdog.test.ts` (32).
- `src/__tests__/ci-cd/backup-recovery-timed-rehearsal.db.test.ts`: timed end-to-end synthetic rehearsal at production-like size (skips without `age`).
- Already present and re-run locally with real `age`/`pg_dump`/`psql` on 2027-01-01 (all passing): least-privilege `opsiq_backup` role (`scripts/backup/opsiq-backup-role.sql`) and credential check; two-recipient encryption with either identity alone; wrong-identity, tampered-ciphertext and production-target refusal; manifest HMAC; erasure-ledger append/verify and restore reconciliation (`RESTORE_SERVICEABLE=NO_UNTIL_ERASURE_RECONCILED`); Bucket Lock definition and drift check; credential isolation (writer cannot decrypt); QBO gate fail-closed cases.

### 5. Synthetic rehearsal result (LOCAL_PROVEN on synthetic data only; NOT an RTO proof)

One run, loopback PostgreSQL 16, 103.6 MB logical, 200,457 synthetic rows: backup (role, gate, `pg_dump | gzip | age`, manifest) 0.84 s; decrypt with the escrow identity alone plus restore into a fresh database 1.41 s; row counts and content digest identical, verification 1.38 s; ciphertext 5.7 MB. Not measured and not claimed: R2 transfer, a real Neon restore or project provisioning, application re-pointing, erasure-ledger replay against real records, human authorisation time, real-data compression. The hostile delete/overwrite test against the real provider (step 12 above) remains an owner-supervised step; only the provider-free simulation has run.

### 6. Owner actions required (each needs its own authorisation; none taken)

1. Confirm Cloudflare R2 enablement and free allowances; create the private bucket, the Bucket Lock rules (`scripts/r2-bucket-lock-config.json`) and 35-day lifecycle with a bucket-admin credential that never enters GitHub, the repository, logs or chat.
2. Generate the two age identities offline (primary, escrow); only the public recipients go into `backup-write`.
3. Create the `opsiq_backup` role in Production (`scripts/backup/opsiq-backup-role.sql`) and the separate writer/recovery/ledger credentials and environments per this runbook.
4. Confirm whether Production holds QuickBooks data and the value of `PRODUCTION_QBO_ENABLED` (decides whether the gate ALLOWs).
5. One supervised first backup, one ciphertext verification, one local restore into a disposable database, the hostile lock test, and a timed rehearsal; only then a separate authorisation may add schedules (backup, rehearsal, watchdog) and retire the legacy rehearsal.
6. Before any Production QuickBooks connection: delete the snapshots and the archived branch, and set and verify history retention 0 (D3).
