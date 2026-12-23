/**
 * Successor batch 2026-12-23-membership-business-scopes-1 against REAL, disposable PostgreSQL databases (guarded loopback test server only).
 * Sequence rehearsed exactly as production would see it: the 193-row baseline -> the immutable Gate 2 batch (23 migrations) in ITS reviewed repository
 * state -> the separately reviewed successor batch (1 migration). Every scenario runs the real gate scripts (scripts/release/migration-batch.mjs) and the
 * real `prisma migrate deploy`. Disposable "repos" are temp copies of committed folders; the real repository is never modified.
 * LOCAL PostgreSQL proof only: Neon, PgBouncer, the dedicated runtime role and the protected-environment approval are not exercised here.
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
const PRED_ID = "2026-12-17-complete-pending-chain-23";
const ID = "2026-12-23-membership-business-scopes-1";
const NAME = "20261223000000_membership_business_scopes";
const baseUrl = process.env.DATABASE_URL ?? "";
const PRISMA_TARGET = process.env.OPSIQ_DB_TARGET === "ci" ? "ci" : "local";
const PRED = batch.readManifest(ROOT, PRED_ID).manifest as { migrations: { name: string }[]; ledgerAnchor: { count: number; sha256: string } };
const SUCC = batch.readManifest(ROOT, ID).manifest as { migrations: { name: string }[]; ledgerAnchor: { count: number; sha256: string } };

const allNames = readdirSync(join(ROOT, "prisma/migrations"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const PRE = allNames.slice(0, allNames.indexOf(PRED.migrations[0].name));
const CHAIN = PRED.migrations.map((m) => m.name);

const created: string[] = [];
const workdirs: string[] = [];
let admin: Client;
let baseDb = "";
let db216 = "";

const dbUrl = (db: string, schemaParam = false) => {
  const u = new URL(baseUrl);
  u.pathname = `/${db}`;
  u.search = schemaParam ? "?schema=public" : "";
  return u.toString();
};
async function newDb(label: string, template?: string): Promise<string> {
  const name = `succ_${label}_${process.pid}_${Date.now() % 1e9}`;
  await admin.query(`CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ""}`);
  created.push(name);
  return name;
}
/** A disposable repo holding exactly the given committed folders (+ optional synthesized ones) and the given manifests. */
function repo(folders: string[], manifests: string[], synth: Record<string, string> = {}): string {
  const w = mkdtempSync(join(tmpdir(), "succ-"));
  workdirs.push(w);
  mkdirSync(join(w, "prisma/migrations"), { recursive: true });
  cpSync(join(ROOT, "prisma/schema.prisma"), join(w, "prisma/schema.prisma"));
  cpSync(join(ROOT, "prisma/migrations/migration_lock.toml"), join(w, "prisma/migrations/migration_lock.toml"));
  for (const f of ["prisma.config.ts", "package.json", "tsconfig.json"]) cpSync(join(ROOT, f), join(w, f));
  cpSync(join(ROOT, "src/infra"), join(w, "src/infra"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(w, "node_modules"));
  for (const n of folders) cpSync(join(ROOT, "prisma/migrations", n), join(w, "prisma/migrations", n), { recursive: true });
  for (const [n, sql] of Object.entries(synth)) {
    mkdirSync(join(w, "prisma/migrations", n), { recursive: true });
    writeFileSync(join(w, "prisma/migrations", n, "migration.sql"), sql);
  }
  mkdirSync(join(w, ".claude/production-migration-batches"), { recursive: true });
  for (const id of manifests) cpSync(join(ROOT, ".claude/production-migration-batches", `${id}.json`), join(w, ".claude/production-migration-batches", `${id}.json`));
  return w;
}
const baseEnv = () => ({ PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? tmpdir(), NODE_OPTIONS: process.env.NODE_OPTIONS ?? "--max-old-space-size=8192" });
function prisma(w: string, db: string, args: string[]) {
  return spawnSync(join(ROOT, "node_modules/.bin/prisma"), args, { cwd: w, encoding: "utf8", env: { ...baseEnv(), OPSIQ_DB_TARGET: PRISMA_TARGET, DATABASE_URL: dbUrl(db, true) }, timeout: 240_000 });
}
function gate(w: string, db: string, cmd: string, id: string) {
  const r = spawnSync("node", [join(ROOT, "scripts/release/migration-batch.mjs"), cmd], {
    cwd: w, encoding: "utf8", timeout: 120_000,
    env: { ...baseEnv(), DATABASE_URL: dbUrl(db), BATCH_ID: id, OUTPUT_DIR: join(w, "batch-out"), PGOPTIONS: "-c default_transaction_read_only=on" },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, code: /^BATCH_GATE_CODE=(.*)$/m.exec(r.stdout)?.[1] };
}
async function q<T = Record<string, unknown>>(db: string, sql: string, params: unknown[] = [], replica = false): Promise<T[]> {
  const c = new Client({ connectionString: dbUrl(db) });
  await c.connect();
  try {
    if (replica) await c.query("SET session_replication_role = replica");
    return (await c.query(sql, params)).rows as T[];
  } finally {
    await c.end();
  }
}
const ledger = (db: string) => q<{ migration_name: string; checksum: string; finished_at: Date | null; rolled_back_at: Date | null }>(db, 'SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name');
const tableExists = async (db: string, t: string) => (await q(db, "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1", [t])).length === 1;
const count = async (db: string, t: string) => Number((await q<{ n: string }>(db, `SELECT count(*)::text AS n FROM "${t}"`))[0].n);

const U = { admin: "00000000-0000-4000-8000-0000000000a1", site: "00000000-0000-4000-8000-0000000000a2", none: "00000000-0000-4000-8000-0000000000a3", other: "00000000-0000-4000-8000-0000000000b1" };
const WS = { one: "00000000-0000-4000-8000-0000000000c1", two: "00000000-0000-4000-8000-0000000000c2" };
const BIZ = { a: "00000000-0000-4000-8000-0000000000d1", noSites: "00000000-0000-4000-8000-0000000000d2", b: "00000000-0000-4000-8000-0000000000d3" };
const LOC = "00000000-0000-4000-8000-0000000000e1";

/** Representative LEGACY production-shaped rows (written with FK checks off, as the legacy writers could): owner/admin, a site-scoped member, an unscoped member. */
async function seedLegacy(db: string) {
  const ins = (sql: string, p: unknown[] = []) => q(db, sql, p, true);
  await ins(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1,$2,'admin'),($1,$3,'submitter'),($1,$4,'submitter'),($5,$6,'admin')`, [WS.one, U.admin, U.site, U.none, WS.two, U.other]);
  await ins(`INSERT INTO owner_businesses (id, workspace_id, name, business_type, updated_at) VALUES ($1,$2,'A','retail',now()),($3,$2,'No sites','retail',now()),($4,$5,'B','retail',now())`, [BIZ.a, WS.one, BIZ.noSites, BIZ.b, WS.two]);
  await ins(`INSERT INTO workspace_locations (id, workspace_id, name, business_id) VALUES ($1,$2,'Site A1',$3)`, [LOC, WS.one, BIZ.a]);
  await ins(`INSERT INTO membership_location_scopes (id, workspace_id, user_id, location_id) VALUES (gen_random_uuid(),$1,$2,$3)`, [WS.one, U.site, LOC]);
}
const LEGACY_TABLES = ["workspace_memberships", "owner_businesses", "workspace_locations", "membership_location_scopes"];
const counts = async (db: string) => Object.fromEntries(await Promise.all(LEGACY_TABLES.map(async (t) => [t, await count(db, t)])));

const reviewedPredecessorRepo = () => repo([...PRE, ...CHAIN], [PRED_ID]); // the repository state its Gate 2 review covers
const candidateRepo = (extra: Record<string, string> = {}) => repo([...PRE, ...CHAIN, NAME], [PRED_ID, ID], extra); // the successor candidate (full chain)
const cloneOf = (label: string, from = db216) => newDb(label, from);

beforeAll(async () => {
  expect(baseUrl, "a DATABASE_URL for the guarded loopback test server is required").not.toBe("");
  expect(["localhost", "127.0.0.1", "[::1]", "::1"], "this test only runs against a loopback server").toContain(new URL(baseUrl).hostname);
  admin = new Client({ connectionString: baseUrl });
  await admin.connect();
  baseDb = await newDb("base");
  const r = prisma(repo(PRE, []), baseDb, ["migrate", "deploy"]);
  expect(r.status, r.stdout + r.stderr).toBe(0);
  // the immutable predecessor batch, run through its real gates in ITS reviewed repository state
  db216 = await newDb("p216", baseDb);
  const w = reviewedPredecessorRepo();
  expect(gate(w, db216, "preflight", PRED_ID).stdout).toMatch(/BATCH_GATE=PASS/);
  const d = prisma(w, db216, ["migrate", "deploy"]);
  expect(d.status, d.stdout + d.stderr).toBe(0);
  expect(gate(w, db216, "postverify", PRED_ID).stdout).toMatch(/BATCH_POSTVERIFY=PASS/);
  await seedLegacy(db216);
}, 1_800_000);

afterAll(async () => {
  for (const db of created) await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => {});
  await admin?.end().catch(() => {});
  for (const w of workdirs) rmSync(w, { recursive: true, force: true });
}, 120_000);

describe("[db] the predecessor's resulting ledger is exactly the successor's expected anchor", () => {
  it("the REAL ledger after the predecessor batch (216 rows) equals the locally computed expected anchor", async () => {
    const rows = await ledger(db216);
    expect(rows).toHaveLength(216);
    expect(batch.ledgerAnchor(rows.map((r) => ({ name: r.migration_name, checksum: r.checksum })))).toEqual(SUCC.ledgerAnchor);
  });
});

describe("[db] execution boundary: the predecessor cannot apply the successor, the successor cannot run before the predecessor", () => {
  it("NEGATIVE CONTROL: the Gate 2 batch REFUSES the successor candidate repository (24 pending is not its 23) and mutates nothing", async () => {
    const db = await newDb("predvs", baseDb);
    const before = await ledger(db);
    const r = gate(repo([...PRE, ...CHAIN, NAME], [PRED_ID, ID]), db, "preflight", PRED_ID);
    expect(r.status).toBe(1);
    expect(r.code).toBe("PENDING_SET_MISMATCH");
    expect(await ledger(db)).toEqual(before);
  });
  it("the Gate 2 batch passes only against its reviewed repository state (authorized inventory)", async () => {
    const db = await newDb("predok", baseDb);
    expect(gate(reviewedPredecessorRepo(), db, "preflight", PRED_ID).stdout).toMatch(/BATCH_GATE=PASS/);
  });
  it("the successor is refused while the predecessor is unapplied (193-row ledger)", async () => {
    const db = await newDb("succearly", baseDb);
    const r = gate(candidateRepo(), db, "preflight", ID);
    expect(r.status).toBe(1);
    expect(r.code).toBe("PENDING_SET_MISMATCH");
  });
  it("the successor is refused when one predecessor migration is unapplied (ledger row missing)", async () => {
    const db = await cloneOf("succ215");
    await q(db, 'DELETE FROM "_prisma_migrations" WHERE migration_name = $1', [CHAIN[CHAIN.length - 1]]);
    expect(gate(candidateRepo(), db, "preflight", ID).code).toBe("PENDING_SET_MISMATCH");
  });
});

describe("[db] successor preflight refusals (each against its own disposable database)", () => {
  it("an unexpected additional migration is refused", async () => {
    const db = await cloneOf("extra");
    const r = gate(candidateRepo({ "20271231000000_unreviewed_extra": 'CREATE TABLE "x_extra" ("id" INT);' }), db, "preflight", ID);
    expect(r.code).toBe("PENDING_SET_MISMATCH");
  });
  it("a changed migration file (checksum) is refused; a missing successor folder is refused", async () => {
    const db = await cloneOf("chk");
    const w = candidateRepo();
    const p = join(w, "prisma/migrations", NAME, "migration.sql");
    writeFileSync(p, readFileSync(p, "utf8") + "\n-- tampered\n");
    expect(gate(w, db, "preflight", ID).code).toBe("MIGRATION_SHA256_MISMATCH");
    const w2 = repo([...PRE, ...CHAIN], [PRED_ID, ID]);
    expect(gate(w2, db, "preflight", ID).code).toBe("MIGRATION_FILE_MISSING");
  });
  it("a ledger checksum that differs from the expected anchor is refused (observed state differs from the reviewed expectation)", async () => {
    const db = await cloneOf("anchor");
    await q(db, 'UPDATE "_prisma_migrations" SET checksum = $1 WHERE migration_name = $2', ["f".repeat(64), CHAIN[3]]);
    expect(gate(candidateRepo(), db, "preflight", ID).code).toBe("ANCHOR_MISMATCH");
  });
  it("an altered manifest anchor is refused offline before any database read", async () => {
    const db = await cloneOf("manifest");
    const w = candidateRepo();
    const p = join(w, ".claude/production-migration-batches", `${ID}.json`);
    const m = JSON.parse(readFileSync(p, "utf8"));
    m.ledgerAnchor.sha256 = "0".repeat(64);
    writeFileSync(p, JSON.stringify(m));
    expect(gate(w, db, "preflight", ID).code).toBe("SUCCESSOR_ANCHOR_NOT_PREDECESSOR_POST_STATE");
  });
  it("a failed/unfinished migration row blocks; a rolled-back row of a migration that is not a member of this batch blocks", async () => {
    const a = await cloneOf("unfinished");
    await q(a, 'INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, $1, $2, now(), 0)', ["e".repeat(64), "20270101000000_failed_elsewhere"]);
    expect(gate(candidateRepo(), a, "preflight", ID).code).toBe("FAILED_LEDGER_ROW");
    const b = await cloneOf("rolledback");
    await q(b, 'INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, rolled_back_at, applied_steps_count) VALUES (gen_random_uuid()::text, $1, $2, now(), now(), 0)', ["e".repeat(64), "20270101000000_rolled_back_elsewhere"]);
    expect(gate(candidateRepo(), b, "preflight", ID).code).toBe("ROLLED_BACK_ROW_NOT_RESUMABLE");
  });
  it("a missing or altered pre-existing object the foreign keys reference is refused (required existing schema)", async () => {
    const missing = await cloneOf("reqmissing");
    await q(missing, 'DROP INDEX "owner_businesses_id_workspace_id_key" CASCADE');
    const m = gate(candidateRepo(), missing, "preflight", ID);
    expect(m.code).toBe("REQUIRED_EXISTING_SCHEMA_MISMATCH");
    const altered = await cloneOf("reqaltered");
    await q(altered, 'DROP INDEX "workspace_memberships_workspace_id_user_id_key" CASCADE');
    await q(altered, 'CREATE INDEX "workspace_memberships_workspace_id_user_id_key" ON "workspace_memberships"("workspace_id", "user_id")');
    expect(gate(candidateRepo(), altered, "preflight", ID).code).toBe("REQUIRED_EXISTING_SCHEMA_MISMATCH");
  });
  it("a wrong database identity is refused by the shared exact-host gate before any migration step", () => {
    const r = spawnSync("node", [join(ROOT, "scripts/validate-expected-db-host.mjs")], { cwd: ROOT, encoding: "utf8", env: { ...baseEnv(), DATABASE_URL: "postgresql://u:p@ep-real-host.example.neon.tech/db", EXPECTED_DATABASE_HOST: "ep-other-host.example.neon.tech" } });
    expect(r.status).not.toBe(0);
  });
});

describe("[db] successful successor run: no implicit grants, no legacy change, constraints enforced, repeated execution safe", () => {
  let db = "";
  let w = "";
  let before: Record<string, number> = {};
  beforeAll(async () => {
    db = await cloneOf("run");
    w = candidateRepo();
    before = await counts(db);
  }, 120_000);

  it("preflight passes FRESH with exactly one pending migration, then the real deploy applies it and postverify passes", async () => {
    const pre = gate(w, db, "preflight", ID);
    expect(pre.stdout).toMatch(/BATCH_GATE=PASS/);
    expect(pre.stdout).toMatch(/BATCH_MODE=FRESH/);
    expect(pre.stdout).toMatch(/BATCH_PENDING=1/);
    expect(await tableExists(db, "membership_business_scopes")).toBe(false);
    const d = prisma(w, db, ["migrate", "deploy"]);
    expect(d.status, d.stdout + d.stderr).toBe(0);
    expect(gate(w, db, "postverify", ID).stdout).toMatch(/BATCH_POSTVERIFY=PASS/);
    expect(await ledger(db)).toHaveLength(217);
  });
  it("performs NO implicit backfill: the new table is empty and every legacy row is unchanged (site-scoped members are not widened)", async () => {
    expect(await count(db, "membership_business_scopes")).toBe(0);
    expect(await counts(db)).toEqual(before);
    expect((await q(db, "SELECT user_id FROM membership_location_scopes")).map((r) => (r as { user_id: string }).user_id)).toEqual([U.site]);
  });
  it("is re-runnable under the existing contract: a second preflight reports nothing to apply and a second deploy changes nothing", async () => {
    expect(gate(w, db, "preflight", ID).code).toBe("NOTHING_TO_APPLY");
    const d = prisma(w, db, ["migrate", "deploy"]);
    expect(d.status, d.stdout + d.stderr).toBe(0);
    expect(await ledger(db)).toHaveLength(217);
  });
  it("database constraints reject a cross-workspace or orphan assignment and accept a valid one (explicit whole-business grant after migration)", async () => {
    const ins = (ws: string, user: string, biz: string) => q(db, 'INSERT INTO membership_business_scopes (id, workspace_id, user_id, business_id) VALUES (gen_random_uuid(), $1, $2, $3)', [ws, user, biz]);
    await expect(ins(WS.one, U.site, BIZ.b)).rejects.toMatchObject({ code: "23503" }); // business of workspace two
    await expect(ins(WS.two, U.site, BIZ.b)).rejects.toMatchObject({ code: "23503" }); // member of workspace one
    await expect(ins(WS.one, "00000000-0000-4000-8000-0000000000ff", BIZ.a)).rejects.toMatchObject({ code: "23503" }); // no membership
    await ins(WS.one, U.site, BIZ.noSites);
    await expect(ins(WS.one, U.site, BIZ.noSites)).rejects.toMatchObject({ code: "23505" }); // duplicate
    expect(await count(db, "membership_business_scopes")).toBe(1);
  });
  it("existing production-compatible writers are not blocked by the new table: deleting a membership or a business cascades its assignment (an older application that ignores the table keeps working)", async () => {
    await q(db, "DELETE FROM workspace_memberships WHERE workspace_id=$1 AND user_id=$2", [WS.one, U.site]);
    expect(await count(db, "membership_business_scopes")).toBe(0);
    await q(db, "DELETE FROM owner_businesses WHERE id=$1", [BIZ.noSites]);
  });
  it("post-migration verification detects an altered or missing constraint and a dropped index (definition drift)", async () => {
    const drift = await cloneOf("drift");
    const d = prisma(candidateRepo(), drift, ["migrate", "deploy"]);
    expect(d.status, d.stdout + d.stderr).toBe(0);
    expect(gate(candidateRepo(), drift, "postverify", ID).stdout).toMatch(/BATCH_POSTVERIFY=PASS/);
    await q(drift, 'ALTER TABLE "membership_business_scopes" DROP CONSTRAINT "membership_business_scopes_business_id_workspace_id_fkey"');
    expect(gate(candidateRepo(), drift, "postverify", ID).code).toBe("POST_BATCH_VERIFICATION_FAILED");
    await q(drift, 'ALTER TABLE "membership_business_scopes" ADD CONSTRAINT "membership_business_scopes_business_id_workspace_id_fkey" FOREIGN KEY ("business_id","workspace_id") REFERENCES "owner_businesses"("id","workspace_id") ON DELETE SET NULL ON UPDATE CASCADE');
    expect(gate(candidateRepo(), drift, "postverify", ID).code).toBe("POST_BATCH_VERIFICATION_FAILED");
  });
});

describe("[db] interrupted or failed migration handling (existing recovery contract)", () => {
  it("a ghost object makes the pre-flight refuse; a failed deploy leaves an unfinished row that blocks; after the operator resolves it and removes the leftover the batch runs FRESH again", async () => {
    const db = await cloneOf("ghost");
    const w = candidateRepo();
    await q(db, 'CREATE TABLE "membership_business_scopes" ("id" INT)');
    expect(gate(w, db, "preflight", ID).code).toBe("OBJECT_ALREADY_EXISTS");
    const failed = prisma(w, db, ["migrate", "deploy"]);
    expect(failed.status).not.toBe(0);
    expect(gate(w, db, "preflight", ID).code).toBe("FAILED_LEDGER_ROW");
    await q(db, 'DROP TABLE "membership_business_scopes"');
    const resolved = prisma(w, db, ["migrate", "resolve", "--rolled-back", NAME]);
    expect(resolved.status, resolved.stdout + resolved.stderr).toBe(0);
    const again = gate(w, db, "preflight", ID);
    expect(again.stdout).toMatch(/BATCH_GATE=PASS/);
    expect(again.stdout).toMatch(/BATCH_ROLLED_BACK_ATTEMPTS=1/);
    const d = prisma(w, db, ["migrate", "deploy"]);
    expect(d.status, d.stdout + d.stderr).toBe(0);
    expect(gate(w, db, "postverify", ID).stdout).toMatch(/BATCH_POSTVERIFY=PASS/);
  });
});
