/**
 * Complete-pending-chain manifest (schemaVersion 2) and its statement-pinned exceptions (scripts/release/migration-batch.mjs,
 * scripts/release/migration-additive-scan.mjs). Pure tests: no database. The exceptions are explicit, one per statement and rule, and the
 * additive-only scanner itself is unchanged for every migration that carries no exception.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
// @ts-expect-error -- plain ESM script without type declarations
import * as batch from "../../../scripts/release/migration-batch.mjs";
// @ts-expect-error -- plain ESM script without type declarations
import * as scan from "../../../scripts/release/migration-additive-scan.mjs";

const ROOT = join(__dirname, "../../..");
const BATCH_ID = "2026-12-17-complete-pending-chain-23";
const loaded = batch.readManifest(ROOT, BATCH_ID);
const real = loaded.manifest as Manifest;
const local: Map<string, { sha256: string | null; sql: string | null }> = batch.readLocalMigrations(ROOT);
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const sqlOf = (n: string) => readFileSync(join(ROOT, "prisma/migrations", n, "migration.sql"), "utf8");

type Exc = { kind: string; statementSha256?: string; expr?: string; table?: string; maxRows?: number; index?: string; requiresFunctions?: string[]; justification: string };
type Mig = { name: string; sha256: string; creates: Record<string, unknown[]>; rollbackSql: string; exceptions?: Exc[]; recoveryClass?: string };
type Manifest = { schemaVersion: number; batchId: string; description: string; ledgerAnchor: { count: number; sha256: string }; migrations: Mig[] };

const FLAGGED = [
  "20261207010001_outcome_learning_facts_guards",
  "20261212090000_location_business_link",
  "20261212130000_delegated_task_work_packages",
  "20261212140000_org_units",
  "20261213150000_approval_amount",
  "20261213160000_session_mfa_method",
  "20261216000000_owner_daily_brief_preference",
];

describe("the complete pending-chain manifest", () => {
  it("loads, passes the strict v2 schema and lists the 23 pending migrations in order", () => {
    expect(loaded.ok).toBe(true);
    expect(real.schemaVersion).toBe(2);
    expect(real.migrations).toHaveLength(23);
    expect(real.migrations[0].name).toBe("20261206000000_finance_verification_separation_of_duty");
    expect(real.migrations[22].name).toBe("20261217010000_governed_action_exposure");
    expect(batch.validateManifestShape(real, BATCH_ID)).toEqual({ ok: true, errors: [] });
  });

  it("every migration exists in main, matches its sha256, is scanned (with only its exceptions) and creates exactly what the manifest lists", () => {
    expect(batch.checkBatchFiles(real, local)).toEqual([]);
  });

  it("the anchor is the production-verified 193-row ledger: the 193 migrations before the chain, hashed as production records them", () => {
    const names = [...local.keys()].sort();
    const prefix = names.slice(0, names.indexOf(real.migrations[0].name));
    expect(prefix).toHaveLength(193);
    expect(prefix[192]).toBe("20261119140000_subscription_stripe_subscription_created_at");
    const a = batch.ledgerAnchor(prefix.map((n) => ({ name: n, checksum: local.get(n)!.sha256 })));
    expect(a).toEqual(real.ledgerAnchor);
    // the chain is exactly main's remaining migrations
    expect(names.slice(prefix.length)).toEqual(real.migrations.map((m) => m.name));
  });

  it("exactly the seven reviewed migrations carry an exception and each is bound by name and sha256", () => {
    expect(real.migrations.filter((m) => m.exceptions).map((m) => m.name)).toEqual(FLAGGED);
    for (const m of real.migrations) expect(m.sha256).toBe(local.get(m.name)!.sha256);
  });

  it("the unmodified additive-only scanner still REJECTS every one of the seven (no global weakening)", () => {
    for (const n of FLAGGED) expect(scan.scanAdditiveOnly(sqlOf(n)).ok, n).toBe(false);
    // and the other sixteen pass it unchanged
    for (const m of real.migrations.filter((x) => !x.exceptions)) expect(scan.scanAdditiveOnly(sqlOf(m.name)).ok, m.name).toBe(true);
  });
});

describe("manifest schema for exceptions is strict and fail-closed", () => {
  const bad = (mut: (m: Manifest) => void) => {
    const m = clone(real);
    mut(m);
    const r = batch.validateManifestShape(m, BATCH_ID);
    expect(r.ok).toBe(false);
    return r.errors.join(" | ");
  };
  const idx = (n: string) => real.migrations.findIndex((m) => m.name === n);

  it("exceptions and the new object kinds exist only in schemaVersion 2; the v1 cap of 10 is unchanged, the v2 cap is 25", () => {
    expect(bad((m) => { m.schemaVersion = 1; })).toMatch(/exceptions|batch size 23 exceeds the cap of 10|unexpected/);
    expect(batch.BATCH_SIZE_CAP).toBe(10);
    expect(batch.BATCH_SIZE_CAP_V2).toBe(25);
    expect(bad((m) => { m.migrations.push({ ...clone(m.migrations[0]), name: "20271231000001_extra_a", exceptions: undefined }, { ...clone(m.migrations[0]), name: "20271231000002_extra_b", exceptions: undefined }, { ...clone(m.migrations[0]), name: "20271231000003_extra_c", exceptions: undefined }); })).toMatch(/exceeds the cap of 25/);
  });
  it("rejects an unknown exception kind, a wildcard-style field, a short justification and a malformed statement hash", () => {
    const i = idx("20261213150000_approval_amount");
    expect(bad((m) => { m.migrations[i].exceptions![0].kind = "ALLOW_ALL"; })).toMatch(/kind must be one of/);
    expect(bad((m) => { (m.migrations[i].exceptions![0] as Record<string, unknown>).any = true; })).toMatch(/unexpected field 'any'/);
    expect(bad((m) => { m.migrations[i].exceptions![0].justification = "ok"; })).toMatch(/justification/);
    expect(bad((m) => { m.migrations[i].exceptions![0].statementSha256 = "*"; })).toMatch(/statementSha256/);
    expect(bad((m) => { m.migrations[i].exceptions![0].maxRows = 10_000_000; })).toMatch(/maxRows/);
  });
  it("admits only the two named default expressions", () => {
    const i = idx("20261212130000_delegated_task_work_packages");
    expect(bad((m) => { m.migrations[i].exceptions![0].expr = "random()"; })).toMatch(/expr must be one of/);
  });
  it("a trigger-guard migration carries no other exception", () => {
    const i = idx("20261207010001_outcome_learning_facts_guards");
    expect(bad((m) => { m.migrations[i].exceptions!.push(clone(real.migrations[idx("20261213150000_approval_amount")].exceptions![0])); })).toMatch(/carries no other exception/);
  });
});

describe("checkBatchFiles refuses every unauthorized or over-broad exception", () => {
  const fails = (mut: (m: Manifest) => void) => {
    const m = clone(real);
    mut(m);
    return batch.checkBatchFiles(m, local) as { code: string; detail: string }[];
  };
  const idx = (n: string) => real.migrations.findIndex((m) => m.name === n);

  it("removing an exception makes the migration fail the additive scan again (missing exception declaration)", () => {
    for (const n of FLAGGED) {
      const i = idx(n);
      const f = fails((m) => { delete m.migrations[i].exceptions; });
      expect(f.some((x) => x.code === "NOT_ADDITIVE_ONLY"), n).toBe(true);
    }
  });
  it("an exception pinned to a statement that is not in the file, or to the wrong statement, is refused", () => {
    const i = idx("20261213150000_approval_amount");
    expect(fails((m) => { m.migrations[i].exceptions![0].statementSha256 = "0".repeat(64); }).some((x) => /not in this migration/.test(x.detail))).toBe(true);
    const other = scan.normalizedStatements(sqlOf("20261213150000_approval_amount"))[0].sha256; // the ADD COLUMN statement
    expect(fails((m) => { m.migrations[i].exceptions![0].statementSha256 = other; }).length).toBeGreaterThan(0);
  });
  it("an exception that the pinned statement does not need is refused (no standing pre-approval)", () => {
    const i = idx("20261213150000_approval_amount");
    const colHash = scan.normalizedStatements(sqlOf("20261213150000_approval_amount"))[0].sha256;
    const f = fails((m) => { m.migrations[i].exceptions = [{ kind: "LITERAL_DEFAULT_EXPR", statementSha256: colHash, expr: "ARRAY[]::TEXT[]", justification: "x".repeat(40) }]; });
    expect(f.some((x) => /not needed|not in this migration|stale/.test(x.detail))).toBe(true);
  });
  it("a LITERAL_DEFAULT_EXPR does not authorise a different function call in the same statement", () => {
    const sql = 'CREATE TABLE "t" ("id" UUID NOT NULL DEFAULT gen_random_uuid(), "x" TEXT NOT NULL DEFAULT lower(\'A\'));';
    const h = scan.normalizedStatements(sql)[0].sha256;
    const r = scan.scanWithExceptions(sql, [{ kind: "LITERAL_DEFAULT_EXPR", statementSha256: h, expr: "gen_random_uuid()" }]);
    expect(r.ok).toBe(false);
    expect(r.violations.map((v: { reason: string }) => v.reason).join(" ")).toMatch(/lower|not a literal/);
  });
  it("VALIDATED_CONSTRAINT only lifts the NOT VALID rule for its own table; DROP_CHAIN_INDEX only admits exactly its index", () => {
    const sql = 'ALTER TABLE "a" ADD CONSTRAINT "c" CHECK ("x" > 0);';
    const h = scan.normalizedStatements(sql)[0].sha256;
    expect(scan.scanWithExceptions(sql, [{ kind: "VALIDATED_CONSTRAINT", statementSha256: h, table: "b" }]).ok).toBe(false);
    expect(scan.scanWithExceptions(sql, [{ kind: "VALIDATED_CONSTRAINT", statementSha256: h, table: "a" }]).ok).toBe(true);
    const d = "DROP INDEX \"i1\"; ";
    const hd = scan.normalizedStatements(d)[0].sha256;
    expect(scan.scanWithExceptions(d, [{ kind: "DROP_CHAIN_INDEX", statementSha256: hd, index: "i2" }]).ok).toBe(false);
    expect(scan.scanWithExceptions(d, [{ kind: "DROP_CHAIN_INDEX", statementSha256: hd, index: "i1" }]).ok).toBe(true);
    // never DROP TABLE / DROP COLUMN, whatever the exception says
    const t = 'DROP TABLE "x";';
    expect(scan.scanWithExceptions(t, [{ kind: "DROP_CHAIN_INDEX", statementSha256: scan.normalizedStatements(t)[0].sha256, index: "x" }]).ok).toBe(false);
  });
  it("a DROP_CHAIN_INDEX of an index no earlier migration of the manifest creates (a pre-existing production index) is refused", () => {
    const i = idx("20261212130000_delegated_task_work_packages");
    const f = fails((m) => {
      const x = m.migrations[i].exceptions!.find((e) => e.kind === "DROP_CHAIN_INDEX")!;
      // pretend the creator migration is absent: the index then pre-exists outside the chain
      const j = idx("20261212120000_delegated_task_process_link");
      m.migrations[j].creates.indexes = (m.migrations[j].creates.indexes as { name: string }[]).filter((ix) => ix.name !== x.index);
    });
    expect(f.some((x) => x.code === "DROP_TARGET_NOT_CHAIN_OBJECT")).toBe(true);
  });
  it("a trigger-guard file with any other statement, a tagged dollar quote or an undeclared callee is refused", () => {
    const guardSql = sqlOf("20261207010001_outcome_learning_facts_guards");
    expect(scan.scanTriggerGuardFile(guardSql).ok).toBe(true);
    expect(scan.scanTriggerGuardFile(guardSql + '\nDROP TABLE "outcome_learning_facts";').ok).toBe(false);
    expect(scan.scanTriggerGuardFile(guardSql + '\nUPDATE "users" SET email = \'x\';').ok).toBe(false);
    expect(scan.scanTriggerGuardFile(guardSql.replace("AS $$", "AS $fn$")).ok).toBe(false);
    expect(scan.scanTriggerGuardFile(guardSql.replace("SET search_path = pg_catalog, public, pg_temp", "")).ok).toBe(false);
    const i = idx("20261207010001_outcome_learning_facts_guards");
    const f = fails((m) => { m.migrations[i].exceptions![0].requiresFunctions = []; });
    expect(f.some((x) => x.code === "GUARD_FUNCTION_UNDECLARED")).toBe(true);
  });
  it("a tampered migration file or a changed object list is refused", () => {
    const i = idx("20261216000000_owner_daily_brief_preference");
    expect(fails((m) => { m.migrations[i].sha256 = "a".repeat(64); }).some((x) => x.code === "MIGRATION_SHA256_MISMATCH")).toBe(true);
    expect(fails((m) => { (m.migrations[i].creates.tables as string[]).push("extra_table"); }).some((x) => x.code === "MANIFEST_OBJECTS_MISMATCH")).toBe(true);
  });
  it("the identifiers the scanner derives are the 63-byte-truncated names PostgreSQL really stores", () => {
    const long = `${"x".repeat(80)}`;
    const r = scan.scanAdditiveOnly(`CREATE INDEX "${long}" ON "t"("c");`);
    expect(r.ok).toBe(true);
    expect(r.creates.indexes[0].name).toHaveLength(63);
  });
});
