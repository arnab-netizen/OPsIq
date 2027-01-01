/**
 * TIMED SYNTHETIC RECOVERY REHEARSAL (engineering acceptance targets RPO 24 h / RTO 4 h are UNPROVEN until a timed,
 * representative end-to-end rehearsal succeeds; this is the synthetic, local part of that evidence).
 *
 * A disposable loopback database is filled with SYNTHETIC rows only, sized like the production logical size recorded in
 * Neon metadata (~86 MB), then the REAL scripts run end to end with real `age`, `pg_dump` and `psql`:
 *   opsiq_backup role -> backup-database-r2.sh (2 recipients, manifest HMAC) -> checksum verify + decrypt (either identity)
 *   -> restore-database-r2.sh into a second disposable database -> per-table row counts and content digest identical.
 * Phase durations are printed as one machine-readable RECOVERY_REHEARSAL_TIMING line written to $OPSIQ_REHEARSAL_TIMING_FILE when set. What this does NOT measure (and must
 * not be claimed): R2 upload/download latency, Neon project/branch provisioning, application re-pointing, human approval time.
 *
 * Requires TEST_WITH_DB=true and the age, age-keygen, pg_dump, psql binaries; skips otherwise (the CI DB job has no `age`).
 * Never touches Production or any non-loopback database.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { Client } from "pg";

import { SHOULD_RUN_DB_TESTS } from "@/__tests__/test-helpers/db-test-gate";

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

const suffix = randomBytes(4).toString("hex");
const SRC_DB = `opsiq_rto_src_${suffix}`;
const DST_DB = `opsiq_rto_dst_${suffix}`;
const ROLE = "opsiq_backup";
const ROLE_PW = "bk-" + randomBytes(8).toString("hex");
const MANIFEST_KEY = "manifest-signing-key-at-least-32-chars-" + randomBytes(6).toString("hex");

function adminParts() {
  const u = new URL(process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL ?? "");
  if (!/^(localhost|127\.|\[?::1\]?$)/.test(u.hostname)) throw new Error("SAFETY GATE: this rehearsal only runs against a loopback database");
  return { host: u.hostname === "::1" ? "localhost" : u.hostname, port: u.port || "5432", user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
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

describe.skipIf(!CAN_RUN)("timed synthetic recovery rehearsal (real scripts, real age/pg_dump/psql, loopback only)", () => {
  let work: string;
  let outDir: string;

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "rto-rehearsal-"));
    outDir = join(work, "out");
    await admin("postgres", async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${SRC_DB}`);
      await c.query(`DROP DATABASE IF EXISTS ${DST_DB}`);
      await c.query(`CREATE DATABASE ${SRC_DB}`);
      await c.query(`CREATE DATABASE ${DST_DB}`);
    });
    await admin(SRC_DB, async (c) => {
      await c.query(`CREATE TABLE synthetic_records (id bigint PRIMARY KEY, body text NOT NULL, amount numeric(12,2) NOT NULL)`);
      await c.query(`CREATE TABLE qbo_connections (id uuid PRIMARY KEY)`); // empty: the QBO gate must ALLOW (synthetic)
      // ~430 bytes of synthetic text per row; volume chosen so the table's logical size is near the production logical size.
      const rows = Math.ceil(TARGET_LOGICAL_BYTES / 430);
      await c.query(`INSERT INTO synthetic_records SELECT g, repeat(md5(g::text), 12), (g % 100000) / 7.0 FROM generate_series(1, $1::int) g`, [rows]);
    });
    const apply = spawnSync("psql", [urlFor(SRC_DB), "-X", "-v", "ON_ERROR_STOP=1", "-q", "-f", ROLE_SQL], { encoding: "utf8" });
    expect(apply.status, apply.stderr).toBe(0);
    await admin(SRC_DB, async (c) => {
      await c.query(`ALTER ROLE ${ROLE} PASSWORD '${ROLE_PW}'`);
    });
  }, 300_000);

  afterAll(async () => {
    rmSync(work, { recursive: true, force: true });
    await admin("postgres", async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${SRC_DB}`);
      await c.query(`DROP DATABASE IF EXISTS ${DST_DB}`);
    }).catch(() => undefined);
    await admin("postgres", async (c) => {
      await c.query(`DROP OWNED BY ${ROLE}`).catch(() => undefined);
      await c.query(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => undefined);
    }).catch(() => undefined);
  });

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
