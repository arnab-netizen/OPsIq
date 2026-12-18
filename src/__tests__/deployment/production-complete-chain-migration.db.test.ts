/**
 * Complete pending chain (schemaVersion 2 manifest, 23 migrations) against REAL PostgreSQL databases: disposable, created and dropped by this test on
 * the guarded loopback test server. The baseline is a database migrated with exactly the 193 migrations production has (the production-verified ledger
 * anchor), seeded with representative rows; every scenario then runs the real gate scripts (scripts/release/migration-batch.mjs) and the real
 * `prisma migrate deploy` against a copy of that baseline.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { spawnSync } from "child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
// @ts-expect-error -- plain ESM script without type declarations
import * as batch from "../../../scripts/release/migration-batch.mjs";
const ROOT = join(__dirname, "../../..");
const BATCH_ID = "2026-12-17-complete-pending-chain-23";
const baseUrl = process.env.DATABASE_URL ?? "";
const PRISMA_TARGET = process.env.OPSIQ_DB_TARGET === "ci" ? "ci" : "local";
const REAL = batch.readManifest(ROOT, BATCH_ID).manifest as Manifest;

type Mig = { name: string; sha256: string; creates: Record<string, unknown[]>; rollbackSql: string; exceptions?: { kind: string }[] };
type Manifest = { schemaVersion: number; batchId: string; description: string; ledgerAnchor: { count: number; sha256: string }; migrations: Mig[] };

const allNames = readdirSync(join(ROOT, "prisma/migrations"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const PRE = allNames.slice(0, allNames.indexOf(REAL.migrations[0].name));

const created: string[] = [];
const workdirs: string[] = [];
let admin: Client;

const dbUrl = (db: string, schemaParam = false) => {
  const u = new URL(baseUrl);
  u.pathname = `/${db}`;
  u.search = schemaParam ? "?schema=public" : "";
  return u.toString();
};

async function newDb(label: string): Promise<string> {
  const name = `batchrec_${label}_${process.pid}_${Date.now() % 1e9}`;
  await admin.query(`CREATE DATABASE ${name}`);
  created.push(name);
  return name;
}

/** A disposable "repo": schema + prisma config + the given migration folders (copied from main or synthesized). */
function workdir(migrations: Record<string, string | null>, manifest?: Manifest): string {
  const w = mkdtempSync(join(tmpdir(), "batchrec-"));
  workdirs.push(w);
  mkdirSync(join(w, "prisma/migrations"), { recursive: true });
  cpSync(join(ROOT, "prisma/schema.prisma"), join(w, "prisma/schema.prisma"));
  cpSync(join(ROOT, "prisma/migrations/migration_lock.toml"), join(w, "prisma/migrations/migration_lock.toml"));
  for (const f of ["prisma.config.ts", "package.json", "tsconfig.json"]) cpSync(join(ROOT, f), join(w, f));
  cpSync(join(ROOT, "src/infra"), join(w, "src/infra"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(w, "node_modules"));
  for (const [name, sql] of Object.entries(migrations)) addMigration(w, name, sql);
  if (manifest) writeManifest(w, manifest);
  return w;
}
function addMigration(w: string, name: string, sql: string | null) {
  if (sql === null) cpSync(join(ROOT, "prisma/migrations", name), join(w, "prisma/migrations", name), { recursive: true });
  else {
    mkdirSync(join(w, "prisma/migrations", name), { recursive: true });
    writeFileSync(join(w, "prisma/migrations", name, "migration.sql"), sql);
  }
}
function writeManifest(w: string, m: Manifest) {
  mkdirSync(join(w, ".claude/production-migration-batches"), { recursive: true });
  writeFileSync(join(w, ".claude/production-migration-batches", `${m.batchId}.json`), JSON.stringify(m, null, 2));
}

const baseEnv = () => ({ PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? tmpdir(), NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--max-old-space-size=8192" });

function prisma(w: string, db: string, args: string[]) {
  return spawnSync(join(ROOT, "node_modules/.bin/prisma"), args, {
    cwd: w,
    encoding: "utf8",
    env: { ...baseEnv(), OPSIQ_DB_TARGET: PRISMA_TARGET, DATABASE_URL: dbUrl(db, true) },
    timeout: 240_000,
  });
}

function gate(w: string, db: string, cmd: string, extra: Record<string, string> = {}, id = BATCH_ID) {
  const out = join(w, "batch-out");
  const r = spawnSync("node", [join(ROOT, "scripts/release/migration-batch.mjs"), cmd], {
    cwd: w,
    encoding: "utf8",
    env: { ...baseEnv(), DATABASE_URL: dbUrl(db), BATCH_ID: id, OUTPUT_DIR: out, PGOPTIONS: "-c default_transaction_read_only=on", ...extra },
    timeout: 120_000,
  });
  const code = /^BATCH_GATE_CODE=(.*)$/m.exec(r.stdout)?.[1];
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, code, out };
}

async function q<T = Record<string, unknown>>(db: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const c = new Client({ connectionString: dbUrl(db) });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows as T[];
  } finally {
    await c.end();
  }
}
const ledger = (db: string) => q<{ migration_name: string; checksum: string; finished_at: Date | null; rolled_back_at: Date | null }>(db, 'SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name COLLATE "C"');
const tableExists = async (db: string, t: string) => (await q(db, "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1", [t])).length === 1;

const preMigrations = (): Record<string, null> => Object.fromEntries(PRE.map((n) => [n, null]));



const PRE_NAMES = PRE;
let baseDb = "";

/** Insert N minimal rows into a table with FK/trigger checks off (replica role), filling every NOT NULL column without a default by type. */
async function seed(db: string, table: string, n: number, over: Record<string, string> = {}) {
  const cols = await q<{ column_name: string; data_type: string; udt_name: string }>(
    db,
    "SELECT column_name, data_type, udt_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND is_nullable='NO' AND column_default IS NULL AND is_generated='NEVER' ORDER BY ordinal_position",
    [table],
  );
  const val = (c: { column_name: string; data_type: string; udt_name: string }) => {
    if (over[c.column_name] !== undefined) return over[c.column_name];
    if (c.data_type === "uuid") return "gen_random_uuid()";
    if (/timestamp/.test(c.data_type)) return "now()";
    if (/int|numeric|double|real/.test(c.data_type)) return "0";
    if (c.data_type === "boolean") return "false";
    if (/json/.test(c.data_type)) return "'{}'::jsonb";
    if (c.data_type === "ARRAY") return "ARRAY[]::text[]";
    if (c.data_type === "USER-DEFINED") return `(SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='${c.udt_name}' ORDER BY enumsortorder LIMIT 1)::${'"' + c.udt_name + '"'}`;
    return "('seed-' || gen_random_uuid()::text)";
  };
  const c = new Client({ connectionString: dbUrl(db) });
  await c.connect();
  try {
    await c.query("SET session_replication_role = replica");
    for (let i = 0; i < n; i++) {
      const list = cols.map((x) => `"${x.column_name}"`).join(", ");
      const vals = cols.map(val).join(", ");
      await c.query(`INSERT INTO "${table}" (${list}) VALUES (${vals})`);
    }
  } finally {
    await c.end();
  }
}
const count = async (db: string, table: string) => Number((await q<{ n: string }>(db, `SELECT count(*)::text AS n FROM "${table}"`))[0].n);
const cloneDb = async (label: string) => {
  const name = `chain_${label}_${process.pid}_${Date.now() % 1e9}`;
  await admin.query(`CREATE DATABASE ${name} TEMPLATE ${baseDb}`);
  created.push(name);
  return name;
};

/** A workdir holding the 193 baseline folders plus the first `k` chain folders (k = 23 means the whole chain is present = pending). */
const chainWorkdir = (k: number) => {
  const w = workdir(preMigrations());
  REAL.migrations.slice(0, k).forEach((m) => addMigration(w, m.name, null));
  writeManifest(w, REAL);
  return w;
};

beforeAll(async () => {
  expect(baseUrl, "a DATABASE_URL for the guarded loopback test server is required").not.toBe("");
  expect(["localhost", "127.0.0.1", "[::1]", "::1"], "this test only runs against a loopback server").toContain(new URL(baseUrl).hostname);
  admin = new Client({ connectionString: baseUrl });
  await admin.connect();
  baseDb = await newDb("base");
  const w = workdir(preMigrations());
  const r = prisma(w, baseDb, ["migrate", "deploy"]);
  expect(r.status, r.stdout + r.stderr).toBe(0);
  // representative production-shaped rows in the tables the chain alters (production: sessions 210, delegated_tasks 1, owner_approval_requests 0)
  await seed(baseDb, "sessions", 7);
  await seed(baseDb, "delegated_tasks", 1, { title: "'seeded task'" });
  await seed(baseDb, "owner_approval_requests", 2);
}, 900_000);

afterAll(async () => {
  for (const db of created) await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => {});
  await admin?.end().catch(() => {});
  for (const w of workdirs) rmSync(w, { recursive: true, force: true });
}, 60_000);

describe("[db] complete chain — baseline equals the production-verified 193-row ledger", () => {
  it("the reconstructed baseline ledger equals the manifest anchor (count and sha256)", async () => {
    const rows = await ledger(baseDb);
    expect(rows).toHaveLength(193);
    expect(PRE_NAMES).toHaveLength(193);
    expect(batch.ledgerAnchor(rows.map((r) => ({ name: r.migration_name, checksum: r.checksum })))).toEqual(REAL.ledgerAnchor);
  });
});

describe("[db] complete chain — fresh run (all 23) with the real gates and the real deploy", () => {
  let db = "";
  let w = "";
  beforeAll(async () => {
    db = await cloneDb("fresh");
    w = chainWorkdir(23);
  }, 120_000);

  it("preflight passes FRESH with 23 pending, records the recovery point and mutates nothing", async () => {
    const before = await ledger(db);
    const r = gate(w, db, "preflight");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^BATCH_MODE=FRESH$/m);
    expect(r.stdout).toMatch(/^BATCH_PENDING=23$/m);
    const rp = JSON.parse(readFileSync(join(r.out, "batch-recovery-point.json"), "utf8"));
    expect(rp.walLsn).toMatch(/^[0-9A-F]+\/[0-9A-F]+$/);
    expect(rp.database).toBe(db);
    expect(rp.ledgerAnchor).toEqual(REAL.ledgerAnchor);
    expect(await ledger(db)).toEqual(before);
    expect(await tableExists(db, "org_units")).toBe(false);
  });

  it("prisma migrate status lists exactly the 23 and the cross-check accepts it", () => {
    const st = prisma(w, db, ["migrate", "status"]);
    const ok = gate(w, db, "status-crosscheck", { STATUS_EXIT: String(st.status), STATUS_OUTPUT: st.stdout + st.stderr });
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
  });

  it("the real deploy applies the whole chain; post-verification passes; the ledger is exactly anchor + 23 with matching checksums; a replay is NOTHING_TO_APPLY", async () => {
    const d = prisma(w, db, ["migrate", "deploy"]);
    expect(d.status, d.stdout + d.stderr).toBe(0);
    const pv = gate(w, db, "postverify");
    expect(pv.status, pv.stdout + pv.stderr).toBe(0);
    expect(pv.stdout).toContain("BATCH_POSTVERIFY=PASS");
    const rows = await ledger(db);
    expect(rows).toHaveLength(216);
    expect(rows.every((r) => r.finished_at && !r.rolled_back_at)).toBe(true);
    const byName = new Map(rows.map((r) => [r.migration_name, r.checksum]));
    for (const m of REAL.migrations) expect(byName.get(m.name), m.name).toBe(m.sha256);
    const replay = gate(w, db, "preflight");
    expect(replay.status).toBe(1);
    expect(replay.code).toBe("NOTHING_TO_APPLY");
  });

  it("existing rows are preserved and the new columns carry the reviewed defaults", async () => {
    expect(await count(db, "sessions")).toBe(7);
    expect(await count(db, "delegated_tasks")).toBe(1);
    expect(await count(db, "owner_approval_requests")).toBe(2);
    expect((await q<{ m: string | null }>(db, 'SELECT mfa_method AS m FROM "sessions"')).every((r) => r.m === null)).toBe(true);
    expect((await q<{ a: string | null }>(db, 'SELECT amount_cents AS a FROM "owner_approval_requests"')).every((r) => r.a === null)).toBe(true);
    const t = (await q<{ k: string; d: string[] }>(db, 'SELECT work_package_key AS k, depends_on_package_keys AS d FROM "delegated_tasks"'))[0];
    expect(t.k).toBe("");
    expect(t.d).toEqual([]);
  });

  it("the narrower unique index was dropped and the work-package unique index exists (63-byte truncated name)", async () => {
    expect(await q(db, "SELECT 1 FROM pg_indexes WHERE indexname='delegated_tasks_workspace_id_process_execution_task_key_key'")).toHaveLength(0);
    const ix = await q<{ indexdef: string }>(db, "SELECT indexdef FROM pg_indexes WHERE tablename='delegated_tasks' AND indexname LIKE 'delegated_tasks_workspace_id_process_execution_task_key_work%'");
    expect(ix).toHaveLength(1);
    expect(ix[0].indexdef).toMatch(/UNIQUE.*work_package_key/);
  });

  it("constraints and triggers behave: CHECK constraints are validated, guards fire, the append-only guard blocks updates", async () => {
    const v = await q<{ conname: string; convalidated: boolean }>(db, "SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('owner_approval_requests_amount_nonneg','sessions_mfa_method_check','workspace_locations_business_id_fkey','org_units_workspace_id_fkey')");
    expect(v.map((x) => x.conname).sort()).toEqual(["org_units_workspace_id_fkey", "owner_approval_requests_amount_nonneg", "sessions_mfa_method_check", "workspace_locations_business_id_fkey"]);
    expect(v.every((x) => x.convalidated)).toBe(true);
    await expect(q(db, 'UPDATE "owner_approval_requests" SET amount_cents = -1')).rejects.toThrow(/amount_nonneg/);
    await expect(q(db, "UPDATE \"sessions\" SET mfa_method = 'sms'")).rejects.toThrow(/mfa_method_check/);
    const tg = await q<{ tgname: string }>(db, "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = 'outcome_learning_facts'::regclass ORDER BY tgname");
    expect(tg.map((x) => x.tgname)).toEqual(["outcome_learning_facts_append_only", "outcome_learning_facts_chain"]);
    const ins = (ev: string) =>
      q(db, "INSERT INTO \"outcome_learning_facts\" (id, workspace_id, business_id, outcome_id, task_key, fact_key, value, provenance, attested_by_id, evidence_ref) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'o1', 't1', 'QUALITY', 'GOOD', 'INDEPENDENT', gen_random_uuid(), $1)", [ev]);
    await expect(ins("not-a-proof")).rejects.toThrow(/evidence_ref must reference a proof/);
    await ins("proof:" + "0".repeat(8) + "-0000-0000-0000-" + "0".repeat(12));
    await expect(q(db, "UPDATE \"outcome_learning_facts\" SET value = 'TAMPERED'")).rejects.toThrow();
  });

  it("old-application compatibility: inserts and updates written WITHOUT any new column still succeed on every altered table", async () => {
    await seed(db, "sessions", 1); // old shape: no mfa_method
    await seed(db, "delegated_tasks", 1, { title: "'old app task'" }); // old shape: no work_package_key / depends_on
    await seed(db, "owner_approval_requests", 1); // old shape: no amount_cents
    expect(await count(db, "sessions")).toBe(8);
    await q(db, "UPDATE \"delegated_tasks\" SET title = 'renamed by old app'");
  });
});

describe("[db] complete chain — interrupted run resumes from a valid suffix", () => {
  it("a clean prefix of 12 (past the trigger-guard migration) is RESUME_OK for the remaining 11, completes, and verifies", async () => {
    const db = await cloneDb("resume");
    const w = chainWorkdir(12);
    expect(prisma(w, db, ["migrate", "deploy"]).status).toBe(0);
    expect((await ledger(db)).length).toBe(205);
    for (const m of REAL.migrations.slice(12)) addMigration(w, m.name, null);
    const r = gate(w, db, "preflight");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^BATCH_MODE=RESUME$/m);
    expect(r.stdout).toMatch(/^BATCH_PENDING=11$/m);
    expect(r.stdout).toMatch(/^BATCH_APPLIED_PREFIX=12$/m);
    expect(prisma(w, db, ["migrate", "deploy"]).status).toBe(0);
    expect(gate(w, db, "postverify").status).toBe(0);
    expect(await ledger(db)).toHaveLength(216);
  }, 600_000);

  it("a tampered checksum in the applied prefix is refused", async () => {
    const db = await cloneDb("tamper");
    const w = chainWorkdir(6);
    expect(prisma(w, db, ["migrate", "deploy"]).status).toBe(0);
    await q(db, 'UPDATE "_prisma_migrations" SET checksum = $1 WHERE migration_name = $2', ["f".repeat(64), REAL.migrations[2].name]);
    for (const m of REAL.migrations.slice(6)) addMigration(w, m.name, null);
    const r = gate(w, db, "preflight");
    expect(r.status).toBe(1);
    expect(r.code).toBe("APPLIED_PREFIX_INVALID");
  }, 600_000);

  it("a failed (unfinished) ledger row blocks, and a gap in the applied members is refused", async () => {
    const db = await cloneDb("failed");
    const w = chainWorkdir(23);
    await q(db, "INSERT INTO \"_prisma_migrations\" (id, checksum, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, $1, $2, now(), 0)", ["a".repeat(64), REAL.migrations[0].name]);
    const r = gate(w, db, "preflight");
    expect(r.status).toBe(1);
    expect(r.code).toBe("FAILED_LEDGER_ROW");
  });
});

describe("[db] complete chain — hostile refusals before any mutation", () => {
  let db = "";
  let w = "";
  beforeAll(async () => {
    db = await cloneDb("hostile");
    w = chainWorkdir(23);
  }, 120_000);

  it("refuses an unexpected extra pending migration", () => {
    addMigration(w, "20271231000000_unreviewed_extra", 'ALTER TABLE "sessions" ADD COLUMN "unreviewed" TEXT;');
    try {
      const r = gate(w, db, "preflight");
      expect(r.status).toBe(1);
      expect(r.code).toBe("PENDING_SET_MISMATCH");
    } finally {
      rmSync(join(w, "prisma/migrations/20271231000000_unreviewed_extra"), { recursive: true, force: true });
    }
  });

  it("refuses an altered migration file (checksum) including a flagged one", () => {
    for (const n of ["20261213150000_approval_amount", "20261207010001_outcome_learning_facts_guards"]) {
      const p = join(w, "prisma/migrations", n, "migration.sql");
      const orig = readFileSync(p, "utf8");
      writeFileSync(p, orig + "\n-- tampered\n");
      try {
        const r = gate(w, db, "preflight");
        expect(r.status).toBe(1);
        expect(r.code).toBe("MIGRATION_SHA256_MISMATCH");
      } finally {
        writeFileSync(p, orig);
      }
    }
  });

  it("refuses a manifest with a removed exception, an unauthorized exception kind, or a stale exception (missing / unauthorized declarations)", () => {
    const edit = (mut: (m: Manifest) => void) => {
      const m = JSON.parse(JSON.stringify(REAL)) as Manifest;
      mut(m);
      writeManifest(w, m);
      const r = gate(w, db, "preflight");
      writeManifest(w, REAL);
      return r;
    };
    const i = REAL.migrations.findIndex((m) => m.name === "20261213160000_session_mfa_method");
    expect(edit((m) => { delete m.migrations[i].exceptions; }).code).toBe("NOT_ADDITIVE_ONLY");
    expect(edit((m) => { m.migrations[i].exceptions![0].kind = "ALLOW_ALL"; }).code).toBe("MANIFEST_INVALID");
  });

  it("refuses an incorrect database target (a ledger that is not the anchor) and a writable session", async () => {
    const wrong = await newDb("wrong");
    const w2 = workdir(Object.fromEntries(PRE_NAMES.slice(0, 150).map((n) => [n, null])));
    expect(prisma(w2, wrong, ["migrate", "deploy"]).status).toBe(0);
    REAL.migrations.forEach((m) => addMigration(w2, m.name, null));
    PRE_NAMES.slice(150).forEach((n) => addMigration(w2, n, null));
    writeManifest(w2, REAL);
    const r = gate(w2, wrong, "preflight");
    expect(r.status).toBe(1);
    expect(r.code).toBe("PENDING_SET_MISMATCH");
    const rw = gate(w, db, "preflight", { PGOPTIONS: "" });
    expect(rw.status).toBe(1);
    expect(rw.code).toBe("SESSION_NOT_READ_ONLY");
  }, 600_000);

  it("refuses when the row ceiling of a validated-constraint table is exceeded (the check would scan too much under lock)", async () => {
    const big = await cloneDb("ceiling");
    await seed(big, "owner_approval_requests", 1100);
    const r = gate(w, big, "preflight");
    expect(r.status).toBe(1);
    expect(r.code).toBe("EXCEPTION_PRECONDITION_FAILED");
    expect(r.stderr).toMatch(/owner_approval_requests has 1102 rows/);
  }, 300_000);

  it("refuses when the append-only function the guard migration depends on is missing", async () => {
    const nofn = await cloneDb("nofn");
    await q(nofn, "DROP FUNCTION owner_outcome_persistence_append_only() CASCADE");
    const r = gate(w, nofn, "preflight");
    expect(r.status).toBe(1);
    expect(r.code).toBe("EXCEPTION_PRECONDITION_FAILED");
    expect(r.stderr).toMatch(/required function owner_outcome_persistence_append_only/);
  }, 300_000);

  it("refuses when an object the chain will create already exists (a ghost object)", async () => {
    const ghost = await cloneDb("ghost");
    await q(ghost, 'CREATE TABLE "org_units" (id uuid)');
    const r = gate(w, ghost, "preflight");
    expect(r.status).toBe(1);
    expect(r.code).toBe("OBJECT_ALREADY_EXISTS");
  }, 300_000);

  it("post-verification fails if an expected object is missing, a dropped chain index reappears, or a constraint is left unvalidated", async () => {
    const pv = await cloneDb("postfail");
    const w3 = chainWorkdir(23);
    expect(prisma(w3, pv, ["migrate", "deploy"]).status).toBe(0);
    expect(gate(w3, pv, "postverify").status).toBe(0);
    await q(pv, 'DROP INDEX "org_unit_members_workspace_id_user_id_idx"');
    let r = gate(w3, pv, "postverify");
    expect(r.status).toBe(1);
    expect(r.code).toBe("POST_BATCH_VERIFICATION_FAILED");
    await q(pv, 'CREATE INDEX "org_unit_members_workspace_id_user_id_idx" ON "org_unit_members"("workspace_id","user_id")');
    await q(pv, 'CREATE UNIQUE INDEX "delegated_tasks_workspace_id_process_execution_task_key_key" ON "delegated_tasks"("workspace_id","process_execution_task_key")');
    r = gate(w3, pv, "postverify");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/should have been dropped/);
  }, 900_000);

  it("post-verification compares ACTUAL definitions, not existence: a weakened CHECK, a changed default, a rewritten guard function and a changed index all fail", async () => {
    const dv = await cloneDb("defdrift");
    const w4 = chainWorkdir(23);
    expect(prisma(w4, dv, ["migrate", "deploy"]).status).toBe(0);
    expect(gate(w4, dv, "postverify").status).toBe(0);
    const expectDrift = (what: RegExp) => {
      const r = gate(w4, dv, "postverify");
      expect(r.status).toBe(1);
      expect(r.code).toBe("POST_BATCH_VERIFICATION_FAILED");
      expect(r.stderr).toMatch(what);
    };
    // 1. CHECK constraint keeps its name and validated flag but a weaker predicate
    await q(dv, 'ALTER TABLE "owner_approval_requests" DROP CONSTRAINT "owner_approval_requests_amount_nonneg"');
    await q(dv, 'ALTER TABLE "owner_approval_requests" ADD CONSTRAINT "owner_approval_requests_amount_nonneg" CHECK (true)');
    expectDrift(/differs from the reviewed definition/);
    await q(dv, 'ALTER TABLE "owner_approval_requests" DROP CONSTRAINT "owner_approval_requests_amount_nonneg"');
    await q(dv, 'ALTER TABLE "owner_approval_requests" ADD CONSTRAINT "owner_approval_requests_amount_nonneg" CHECK ("amount_cents" IS NULL OR "amount_cents" >= 0)');
    expect(gate(w4, dv, "postverify").status).toBe(0);
    // 2. column default changed
    await q(dv, 'ALTER TABLE "delegated_tasks" ALTER COLUMN "depends_on_package_keys" SET DEFAULT ARRAY[\'x\']::TEXT[]');
    expectDrift(/differs from the reviewed definition/);
    await q(dv, 'ALTER TABLE "delegated_tasks" ALTER COLUMN "depends_on_package_keys" SET DEFAULT ARRAY[]::TEXT[]');
    expect(gate(w4, dv, "postverify").status).toBe(0);
    // 3. guard function rewritten to a no-op (still exists, trigger still attached)
    const body = (await q<{ src: string }>(dv, "SELECT prosrc AS src FROM pg_proc WHERE proname = 'outcome_learning_fact_chain_check'"))[0].src;
    await q(dv, "CREATE OR REPLACE FUNCTION outcome_learning_fact_chain_check() RETURNS TRIGGER AS $f$ BEGIN RETURN NEW; END; $f$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp");
    expectDrift(/functions outcome_learning_fact_chain_check.*differs from the reviewed definition/);
    await q(dv, `CREATE OR REPLACE FUNCTION outcome_learning_fact_chain_check() RETURNS TRIGGER AS $f$${body}$f$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp`);
    expect(gate(w4, dv, "postverify").status).toBe(0);
    // 4. a reviewed index recreated with different columns under the same name
    await q(dv, 'DROP INDEX "org_unit_members_workspace_id_user_id_idx"');
    await q(dv, 'CREATE INDEX "org_unit_members_workspace_id_user_id_idx" ON "org_unit_members"("user_id")');
    expectDrift(/differs from the reviewed definition/);
  }, 900_000);
});

describe("[db] complete chain — the applied prefix is verified against reviewed definitions BEFORE any further migration (phase-aware)", () => {
  const names = REAL.migrations.map((m) => m.name);
  const idxOf = (n: string) => names.indexOf(n);
  const CREATOR = "20261212120000_delegated_task_process_link"; // creates the index a later migration drops
  const DROPPER = "20261212130000_delegated_task_work_packages";
  const DROPPED_INDEX = "delegated_tasks_workspace_id_process_execution_task_key_key";
  const template: Record<number, string> = {};
  const wd: Record<number, string> = {};

  /** A database that has the first k chain migrations applied by the real deploy; the rest of the chain is present as pending files. */
  const prefixTemplate = async (k: number) => {
    const db = await cloneDb(`pfx${k}`);
    const w = chainWorkdir(k);
    const d = prisma(w, db, ["migrate", "deploy"]);
    expect(d.status, d.stdout + d.stderr).toBe(0);
    for (const m of REAL.migrations.slice(k)) addMigration(w, m.name, null);
    template[k] = db;
    wd[k] = w;
  };
  const fromPrefix = async (k: number, label: string) => {
    const name = `chain_${label}_${process.pid}_${Date.now() % 1e9}`;
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${template[k]}`);
    created.push(name);
    return name;
  };
  const ledgerCount = async (db: string) => (await ledger(db)).length;
  const refused = async (k: number, label: string, tamper: (db: string) => Promise<void>, why: RegExp) => {
    const db = await fromPrefix(k, label);
    await tamper(db);
    const before = await ledgerCount(db);
    const r = gate(wd[k], db, "preflight");
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.code).toBe("APPLIED_PREFIX_DEFINITION_MISMATCH");
    expect(r.stderr).toMatch(why);
    // a failed preflight performs no mutation: the ledger is untouched and the pending objects were not created
    expect(await ledgerCount(db)).toBe(before);
    expect(await tableExists(db, "org_units")).toBe(false);
  };

  beforeAll(async () => {
    expect(idxOf(DROPPER)).toBe(idxOf(CREATOR) + 1);
    await prefixTemplate(12);
    await prefixTemplate(idxOf(CREATOR) + 1); // interrupted immediately BEFORE the DROP_CHAIN_INDEX migration
    await prefixTemplate(idxOf(DROPPER) + 1); // interrupted immediately AFTER it
  }, 1_800_000);

  it("a correct ledger with a weakened applied-prefix constraint is refused before any further migration runs", async () => {
    const c = (REAL.migrations[0].creates.constraints as { table: string; name: string }[])[0];
    await refused(12, "weakcon", async (db) => {
      await q(db, `ALTER TABLE "${c.table}" DROP CONSTRAINT "${c.name}"`);
      await q(db, `ALTER TABLE "${c.table}" ADD CONSTRAINT "${c.name}" CHECK (true)`);
    }, /constraint/);
  }, 600_000);

  it("an altered applied-prefix trigger function is refused", async () => {
    await refused(12, "weakfn", async (db) => {
      await q(db, "CREATE OR REPLACE FUNCTION outcome_learning_fact_chain_check() RETURNS TRIGGER AS $f$ BEGIN RETURN NEW; END; $f$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp");
    }, /functions outcome_learning_fact_chain_check.*differs from the reviewed definition/);
  }, 600_000);

  it("a changed applied-prefix column default, and a changed applied-prefix index definition, are refused", async () => {
    // delegated_tasks.depends_on_package_keys (ARRAY[]::TEXT[] default) is added by the DROP_CHAIN_INDEX migration, so it is in the applied prefix after it
    await refused(idxOf(DROPPER) + 1, "weakdef", async (db) => {
      await q(db, 'ALTER TABLE "delegated_tasks" ALTER COLUMN "depends_on_package_keys" DROP DEFAULT');
    }, /column/);
    const ix = (REAL.migrations[1].creates.indexes as { table: string; name: string }[])[0];
    await refused(12, "weakidx", async (db) => {
      await q(db, `DROP INDEX "${ix.name}"`);
      await q(db, `CREATE INDEX "${ix.name}" ON "${ix.table}" (id)`);
    }, /index/);
  }, 600_000);

  it("a disabled guard trigger and an invalid index cannot pass: the definition is intact but the protection is not in effect", async () => {
    await refused(12, "trgoff", async (db) => {
      await q(db, 'ALTER TABLE "outcome_learning_facts" DISABLE TRIGGER outcome_learning_facts_append_only');
    }, /trigger/);
    const ix = (REAL.migrations[1].creates.indexes as { table: string; name: string }[])[0];
    await refused(12, "idxbad", async (db) => {
      await q(db, "UPDATE pg_index SET indisvalid = false WHERE indexrelid = ('public.' || quote_ident($1))::regclass", [ix.name]);
    }, /index/);
  }, 600_000);

  it("after a complete run a disabled guard trigger or an invalid index fails post-verification", async () => {
    const db = await cloneDb("effective");
    const w = chainWorkdir(23);
    expect(prisma(w, db, ["migrate", "deploy"]).status).toBe(0);
    expect(gate(w, db, "postverify").status).toBe(0);
    await q(db, 'ALTER TABLE "outcome_learning_facts" DISABLE TRIGGER outcome_learning_facts_chain');
    let r = gate(w, db, "postverify");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/trigger/);
    await q(db, 'ALTER TABLE "outcome_learning_facts" ENABLE TRIGGER outcome_learning_facts_chain');
    const ix = (REAL.migrations[1].creates.indexes as { name: string }[])[0];
    await q(db, "UPDATE pg_index SET indisvalid = false WHERE indexrelid = ('public.' || quote_ident($1))::regclass", [ix.name]);
    r = gate(w, db, "postverify");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/index/);
  }, 900_000);

  it("a legitimate interruption immediately BEFORE the DROP_CHAIN_INDEX migration resumes (the index must still exist) and completes", async () => {
    const k = idxOf(CREATOR) + 1;
    const db = await fromPrefix(k, "before");
    expect((await q(db, "SELECT 1 FROM pg_indexes WHERE indexname = $1", [DROPPED_INDEX])).length).toBe(1);
    const r = gate(wd[k], db, "preflight");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^BATCH_MODE=RESUME$/m);
    expect(prisma(wd[k], db, ["migrate", "deploy"]).status).toBe(0);
    expect(gate(wd[k], db, "postverify").status).toBe(0);
    expect(await ledgerCount(db)).toBe(216);
  }, 900_000);

  it("a legitimate interruption immediately AFTER it resumes (the index must be gone) and completes", async () => {
    const k = idxOf(DROPPER) + 1;
    const db = await fromPrefix(k, "after");
    expect((await q(db, "SELECT 1 FROM pg_indexes WHERE indexname = $1", [DROPPED_INDEX])).length).toBe(0);
    const r = gate(wd[k], db, "preflight");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^BATCH_MODE=RESUME$/m);
    expect(prisma(wd[k], db, ["migrate", "deploy"]).status).toBe(0);
    expect(gate(wd[k], db, "postverify").status).toBe(0);
  }, 900_000);

  it("phase-awareness cuts both ways: before the drop the index MUST exist; after it, it must NOT", async () => {
    await refused(idxOf(CREATOR) + 1, "missidx", async (db) => {
      await q(db, `DROP INDEX "${DROPPED_INDEX}"`);
    }, new RegExp(DROPPED_INDEX));
    await refused(idxOf(DROPPER) + 1, "resurrect", async (db) => {
      await q(db, `CREATE UNIQUE INDEX "${DROPPED_INDEX}" ON "delegated_tasks"("workspace_id","process_execution_task_key")`);
    }, new RegExp(DROPPED_INDEX));
  }, 600_000);

  it("a fresh chain refuses a weakened or replaced pre-existing guard dependency function (same name, different body or security config)", async () => {
    const db = await cloneDb("depfn");
    const w = chainWorkdir(23);
    await q(db, "CREATE OR REPLACE FUNCTION owner_outcome_persistence_append_only() RETURNS TRIGGER AS $f$ BEGIN RETURN NEW; END; $f$ LANGUAGE plpgsql");
    const r = gate(w, db, "preflight");
    expect(r.status).toBe(1);
    expect(r.code).toBe("EXCEPTION_PRECONDITION_FAILED");
    expect(r.stderr).toMatch(/owner_outcome_persistence_append_only.*reviewed definition/);
  }, 600_000);
});
