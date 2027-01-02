/**
 * TIMED SYNTHETIC RECOVERY REHEARSAL (engineering acceptance targets RPO 24 h / RTO 4 h are UNPROVEN until a timed,
 * representative end-to-end rehearsal succeeds; this is the synthetic, local part of that evidence).
 *
 * A disposable loopback database is filled with SYNTHETIC rows only, sized like the production logical size recorded in
 * Neon metadata (~86 MB), then the REAL scripts run end to end with real `age`, `pg_dump` and `psql`:
 *   per-run backup role (the opsiq_backup script with only its identifier substituted; the shared opsiq_backup is never touched) -> backup-database-r2.sh (2 recipients, manifest HMAC) -> checksum verify + decrypt (either identity)
 *   -> restore-database-r2.sh into a second disposable database -> per-table row counts and content digest identical.
 * Phase durations are printed as one machine-readable RECOVERY_REHEARSAL_TIMING line written to $OPSIQ_REHEARSAL_TIMING_FILE when set. What this does NOT measure (and must
 * not be claimed): R2 upload/download latency, Neon project/branch provisioning, application re-pointing, human approval time.
 *
 * Requires TEST_WITH_DB=true and the age, age-keygen, pg_dump, psql binaries; skips otherwise (the CI DB job has no `age`).
 * Never touches Production or any non-loopback database.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { Client } from "pg";

import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";
import {
  PRODUCTION_BACKUP_ROLE,
  ROLE_FINGERPRINT_SQL,
  confirmDisposableCluster,
  createRehearsalObjects,
  newRehearsalNames,
  newState,
  planCleanup,
  resolveLoopbackConnection,
  roleScriptFor,
} from "@/__tests__/test-helpers/rehearsal-safety";

const have = (bin: string) => spawnSync(bin, ["--version"]).status === 0;
const CAN_RUN = SHOULD_RUN_DB_TESTS && have("age") && have("age-keygen") && have("pg_dump") && have("psql");

const ROOT = process.cwd();
const BACKUP = resolve(ROOT, "scripts/backup-database-r2.sh");
const RESTORE = resolve(ROOT, "scripts/restore-database-r2.sh");
const ROLE_SQL = resolve(ROOT, "scripts/backup/opsiq-backup-role.sql");

/** Logical size of the production branch per Neon metadata on 2027-01-01 (86,196,224 bytes). */
const TARGET_LOGICAL_BYTES = 86_196_224;
/** Generous per-phase ceilings for THIS local pipeline only; the 4 h RTO budget is far larger. */
const PHASE_CEILING_MS = 10 * 60_000;

// Everything below is per-run: the rehearsal NEVER uses, alters or drops the shared `opsiq_backup` role (cluster-wide name).
const NAMES = newRehearsalNames();
const SRC_DB = NAMES.srcDb;
const DST_DB = NAMES.dstDb;
const ROLE = NAMES.role;
const ROLE_PW = "bk-" + randomBytes(8).toString("hex");
const MANIFEST_KEY = "manifest-signing-key-at-least-32-chars-" + randomBytes(6).toString("hex");
const STATE = newState(NAMES);

function adminParts() {
  return resolveLoopbackConnection(process.env); // throws before any connection if the target is not an exact loopback cluster
}
function urlFor(db: string, user?: string, password?: string) {
  const a = adminParts();
  return `postgresql://${encodeURIComponent(user ?? a.user)}:${encodeURIComponent(password ?? a.password)}@${a.host}:${a.port}/${db}`;
}
async function admin<T>(db: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: urlFor(db) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
function keypair() {
  const r = spawnSync("age-keygen", [], { encoding: "utf8" });
  return { identity: r.stdout, recipient: r.stderr.match(/Public key: (age1\S+)/)![1] };
}
function sh(script: string, env: Record<string, string>, args: string[] = []) {
  return spawnSync("bash", [script, ...args], { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env }, encoding: "utf8", timeout: PHASE_CEILING_MS });
}
async function digest(db: string) {
  return admin(db, async (c) => {
    const r = await c.query(`SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '|' ORDER BY x.id)), '') AS m FROM synthetic_records x`);
    return { rows: r.rows[0].n as number, md5: r.rows[0].m as string };
  });
}
async function productionRoleFingerprint() {
  return admin("postgres", async (c) => (await c.query(ROLE_FINGERPRINT_SQL(PRODUCTION_BACKUP_ROLE))).rows);
}

describe.skipIf(!CAN_RUN)("timed synthetic recovery rehearsal (real scripts, real age/pg_dump/psql, loopback only)", () => {
  let work: string | undefined;
  let outDir = "";
  let productionRoleBefore: unknown[] = [];

  beforeAll(async () => {
    // Order matters: every check that can refuse runs BEFORE anything is created; cleanup is driven only by what exists.
    adminParts();
    await admin("postgres", async (c) => confirmDisposableCluster(c));
    productionRoleBefore = await productionRoleFingerprint();
    work = mkdtempSync(join(tmpdir(), "rto-rehearsal-"));
    outDir = join(work, "out");
    await admin("postgres", async (c) => createRehearsalObjects(c, STATE));
    await admin(SRC_DB, async (c) => {
      await c.query(`CREATE TABLE synthetic_records (id bigint PRIMARY KEY, body text NOT NULL, amount numeric(12,2) NOT NULL)`);
      await c.query(`CREATE TABLE qbo_connections (id uuid PRIMARY KEY)`); // empty: the QBO gate must ALLOW (synthetic)
      // ~430 bytes of synthetic text per row; volume chosen so the table's logical size is near the production logical size.
      const rows = Math.ceil(TARGET_LOGICAL_BYTES / 430);
      await c.query(`INSERT INTO synthetic_records SELECT g, repeat(md5(g::text), 12), (g % 100000) / 7.0 FROM generate_series(1, $1::int) g`, [rows]);
    });
    // The SAME role script with only the identifier substituted by the per-run role; a pre-existing opsiq_backup is never touched.
    const scriptFile = join(work, "rehearsal-role.sql");
    writeFileSync(scriptFile, roleScriptFor(readFileSync(ROLE_SQL, "utf8"), ROLE), { mode: 0o600 });
    STATE.created.role = true; // set BEFORE applying so a partially applied script is still cleaned up (name is per-run and was verified absent)
    const apply = spawnSync("psql", [urlFor(SRC_DB), "-X", "-v", "ON_ERROR_STOP=1", "-q", "-f", scriptFile], { encoding: "utf8" });
    expect(apply.status, apply.stderr).toBe(0);
    await admin(SRC_DB, async (c) => {
      await c.query(`ALTER ROLE "${ROLE}" PASSWORD '${ROLE_PW}'`);
    });
  }, 300_000);

  afterAll(async () => {
    if (work) rmSync(work, { recursive: true, force: true });
    // Cleanup runs only what planCleanup derives from objects THIS run created; a refused or failed setup yields no statement.
    const failures: string[] = [];
    for (const step of planCleanup(STATE)) {
      try {
        await admin(step.scope === "src" ? SRC_DB : "postgres", async (c) => c.query(step.sql));
      } catch (e) {
        failures.push(`${step.sql}: ${(e as Error).message}`);
      }
    }
    // The shared production-named role must be byte-for-byte what it was before the rehearsal (absent stays absent).
    if (productionRoleBefore !== undefined && STATE.created.srcDb) {
      const after = await productionRoleFingerprint();
      expect(after).toEqual(productionRoleBefore);
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it("backs up, decrypts with the escrow identity alone, restores into a fresh database, and the data is identical; timings are recorded", async () => {
    const primary = keypair();
    const escrow = keypair();
    const logical = await admin(SRC_DB, async (c) => Number((await c.query(`SELECT pg_database_size(current_database()) AS s`)).rows[0].s));
    expect(logical).toBeGreaterThan(TARGET_LOGICAL_BYTES * 0.8); // representative size, not a toy

    const t0 = Date.now();
    const b = sh(BACKUP, {
      DATABASE_URL: urlFor(SRC_DB, ROLE, ROLE_PW),
      AGE_RECIPIENT: primary.recipient,
      AGE_ESCROW_RECIPIENT: escrow.recipient,
      MANIFEST_SIGNING_KEY: MANIFEST_KEY,
      BACKUP_LOCAL_ONLY_DIR: outDir,
      TMPDIR: work,
    });
    const backupMs = Date.now() - t0;
    expect(b.status, b.stdout + b.stderr).toBe(0);
    expect(b.stdout).toMatch(/QBO_BACKUP_GATE=ALLOW/);
    const objectName = readdirSync(outDir).find((n) => n.endsWith(".sql.gz.age"))!;
    const objectBytes = statSync(join(outDir, objectName)).size;

    // Recovery uses the ESCROW identity alone: proves the independent key can recover without the primary.
    const idFile = join(work, "escrow.key");
    writeFileSync(idFile, escrow.identity, { mode: 0o600 });
    const t1 = Date.now();
    const r = sh(RESTORE, { OPSIQ_DB_TARGET: "local", DATABASE_URL: urlFor(DST_DB), AGE_IDENTITY_FILE: idFile, RESTORE_SOURCE_DIR: outDir, TMPDIR: work }, [objectName]);
    const restoreMs = Date.now() - t1;
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/RESTORE_SERVICEABLE=NO_UNTIL_ERASURE_RECONCILED/);

    const t2 = Date.now();
    const [src, dst] = [await digest(SRC_DB), await digest(DST_DB)];
    const verifyMs = Date.now() - t2;
    expect(dst).toEqual(src);
    expect(src.rows).toBeGreaterThan(100_000);

    const timing = { logical_bytes: logical, ciphertext_bytes: objectBytes, rows: src.rows, backup_ms: backupMs, restore_ms: restoreMs, verify_ms: verifyMs, local_pipeline_ms: backupMs + restoreMs + verifyMs };
    // The test setup swallows console output, so the record goes to a file the operator names (never into the repository).
    if (process.env.OPSIQ_REHEARSAL_TIMING_FILE) writeFileSync(process.env.OPSIQ_REHEARSAL_TIMING_FILE, `RECOVERY_REHEARSAL_TIMING ${JSON.stringify(timing)}\n`);
    expect(backupMs).toBeLessThan(PHASE_CEILING_MS);
    expect(restoreMs).toBeLessThan(PHASE_CEILING_MS);
  }, 900_000);
});
