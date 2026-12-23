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
const SUCCESSOR_BATCH_IDS = ["2026-12-23-membership-business-scopes-1"];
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

  // The historical batch is immutable and is evaluated against ITS reviewed repository state: the migrations up to and including its last
  // one. Migrations added later belong to separately reviewed SUCCESSOR batches (below); they never alter this batch's inventory.
  const last = () => real.migrations[real.migrations.length - 1].name;
  const reviewedState = () => [...local.keys()].filter((n) => n <= last()).sort();

  it("the anchor is the production-verified 193-row ledger: the 193 migrations before the chain, hashed as production records them", () => {
    const names = reviewedState();
    const prefix = names.slice(0, names.indexOf(real.migrations[0].name));
    expect(prefix).toHaveLength(193);
    expect(prefix[192]).toBe("20261119140000_subscription_stripe_subscription_created_at");
    const a = batch.ledgerAnchor(prefix.map((n) => ({ name: n, checksum: local.get(n)!.sha256 })));
    expect(a).toEqual(real.ledgerAnchor);
    // in its reviewed repository state the chain is exactly the manifest's migrations
    expect(names.slice(prefix.length)).toEqual(real.migrations.map((m) => m.name));
  });
  it("every migration newer than the historical chain is covered by exactly one reviewed successor manifest (an unreviewed migration fails here)", () => {
    const newer = [...local.keys()].filter((n) => n > last()).sort();
    const covered: string[] = [];
    for (const id of SUCCESSOR_BATCH_IDS) {
      const m = batch.readManifest(ROOT, id);
      expect(m.ok, id).toBe(true);
      covered.push(...(m.manifest as Manifest).migrations.map((x) => x.name));
    }
    expect(newer).toEqual(covered);
  });
  it("NEGATIVE CONTROL: the historical batch still REFUSES a repository that holds an additional migration (the successor or any unreviewed one) against its authorized 193-row ledger", () => {
    const rows = reviewedState().filter((n) => !real.migrations.some((m) => m.name === n)).map((n) => ({ name: n, checksum: local.get(n)!.sha256, finished_at: new Date(), rolled_back_at: null }));
    expect(rows).toHaveLength(193);
    // the repository exactly as reviewed for this batch passes
    const reviewed = new Map(reviewedState().map((n) => [n, local.get(n)!]));
    expect(batch.classifyBatchLedger({ manifest: real, rows, local: reviewed }).verdict).toBe("FRESH_OK");
    // the current repository (it also holds the successor migration) is refused: the pending set is no longer exactly the manifest
    const current = batch.classifyBatchLedger({ manifest: real, rows, local });
    expect(current.ok).toBe(false);
    expect(current.verdict).toBe("PENDING_SET_MISMATCH");
    // and any other additional migration is refused the same way
    const extra = new Map(reviewed);
    extra.set("20271231000000_unreviewed_extra", { sha256: "b".repeat(64), sql: "SELECT 1;" });
    expect(batch.classifyBatchLedger({ manifest: real, rows, local: extra }).verdict).toBe("PENDING_SET_MISMATCH");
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

describe("owner-required safeguards: exact limits, version isolation, statement identity and parsing boundaries", () => {
  const withCount = (n: number) => {
    const m = clone(real);
    let k = 0;
    while (m.migrations.length < n) m.migrations.push({ ...clone(m.migrations[0]), name: `20271231${String(100000 + k++)}_filler`, exceptions: undefined });
    return batch.validateManifestShape(m, BATCH_ID).errors.join(" | ");
  };
  it("the 25-migration limit is strictly enforced: 25 is not refused for size, 26 is", () => {
    expect(withCount(25)).not.toMatch(/exceeds the cap/);
    expect(withCount(26)).toMatch(/exceeds the cap of 25/);
  });
  it("schemaVersion 1 behaves as before: exceptions, recoveryClass, definitions and the new object kinds are all refused, and the cap stays 10", () => {
    for (const mut of [
      (m: Manifest) => { m.migrations[0].exceptions = [{ kind: "LITERAL_DEFAULT_EXPR", statementSha256: "a".repeat(64), expr: "ARRAY[]::TEXT[]", justification: "x".repeat(60) }]; },
      (m: Manifest) => { m.migrations[0].recoveryClass = "FORWARD_REPAIR_SAFE"; },
      (m: Manifest) => { (m.migrations[0] as Record<string, unknown>).definitions = { "table:x": "y" }; },
    ]) {
      const m = clone(real);
      m.schemaVersion = 1;
      mut(m);
      const r = batch.validateManifestShape(m, BATCH_ID);
      expect(r.ok).toBe(false);
      expect(r.errors.join(" | ")).toMatch(/unexpected field|exceptions|cap of 10/);
    }
  });
  it("an exception pins the exact statement: any alteration of the statement text (even a harmless-looking one) invalidates it", () => {
    const n = "20261213150000_approval_amount";
    const original = sqlOf(n);
    const altered = original.replace(/(ALTER TABLE "owner_approval_requests" ADD CONSTRAINT[^;]*);/, "$1 NOT VALID;");
    const exc = real.migrations.find((m) => m.name === n)!.exceptions!;
    // the pinned hash no longer matches any statement of the altered file, so the exception is refused, not silently re-applied
    const r = scan.scanWithExceptions(altered, clone(exc));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r.violations)).toMatch(/not in this migration|unused|no statement/i);
    const r2 = scan.scanWithExceptions(original.replaceAll("owner_approval_requests", "owner_approval_requests2"), clone(exc));
    expect(r2.ok).toBe(false);
  });
  it("an approved exception cannot carry unreviewed SQL: appending a second statement to the pinned migration fails the scan", () => {
    const n = "20261216000000_owner_daily_brief_preference";
    const exc = real.migrations.find((m) => m.name === n)!.exceptions!;
    const r = scan.scanWithExceptions(`${sqlOf(n)}\nDROP TABLE "sessions";\n`, clone(exc));
    expect(r.ok).toBe(false);
  });
  it("duplicate, malformed and unexpected exception entries are refused", () => {
    const n = "20261213150000_approval_amount";
    const i = real.migrations.findIndex((m) => m.name === n);
    const dup = clone(real);
    dup.migrations[i].exceptions!.push(clone(dup.migrations[i].exceptions![0]));
    expect((batch.checkBatchFiles(dup, local) as { detail: string }[]).length).toBeGreaterThan(0);
    const mal = clone(real);
    (mal.migrations[i].exceptions![0] as Record<string, unknown>).maxRows = -1;
    expect(batch.validateManifestShape(mal, BATCH_ID).ok).toBe(false);
  });
  it("statement parsing: semicolons inside comments and string literals do not split or hide statements; dollar quoting is refused by the general scanner (fail closed)", () => {
    const sql = [
      "-- a comment; with a semicolon; DROP TABLE x;",
      "/* block; comment; DROP TABLE y; */",
      "CREATE TABLE \"t\" (\"id\" TEXT NOT NULL, \"n\" TEXT DEFAULT 'a;b;DROP TABLE z');",
      "CREATE INDEX \"i\" ON \"t\"(\"id\");",
    ].join("\n");
    const st = scan.normalizedStatements(sql) as { statement: string }[];
    expect(st).toHaveLength(2);
    expect(st[0].statement).toMatch(/^CREATE TABLE/);
    expect(st[1].statement).toMatch(/^CREATE INDEX/);
    expect(st.some((x) => /DROP TABLE/.test(x.statement))).toBe(false);
    expect(() => scan.normalizedStatements("CREATE FUNCTION f() RETURNS TRIGGER AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql;")).toThrow(/dollar quoting/);
  });
  it("dollar-quoted function bodies are accepted only by the whole-file trigger-guard lexer, which keeps semicolons inside the body and rejects a statement smuggled after it", () => {
    const fn = "CREATE FUNCTION f() RETURNS TRIGGER AS $$ BEGIN RAISE EXCEPTION 'x; DROP TABLE q;'; RETURN NEW; END; $$ LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp;";
    expect(scan.scanTriggerGuardFile(fn).ok).toBe(true);
    expect(scan.scanTriggerGuardFile(`${fn}\nDROP TABLE "sessions";`).ok).toBe(false);
    expect(scan.scanTriggerGuardFile(`${fn} /* c; */ -- d;\nCREATE INDEX "i" ON "t"("c");`).ok).toBe(false);
  });
  it("a destructive statement hidden after a comment or inside the same line as an approved statement is still scanned", () => {
    const r = scan.scanAdditiveOnly('CREATE INDEX "i" ON "t"("c"); /* ok */ DROP TABLE "t";');
    expect(r.ok).toBe(false);
  });
  it("every schemaVersion 2 migration declares a reviewed definition for each object it creates, one-to-one", () => {
    expect(batch.checkDefinitionCompleteness(real)).toEqual([]);
    const m = clone(real);
    delete (m.migrations[0] as Record<string, unknown>).definitions;
    expect(batch.checkDefinitionCompleteness(m).length).toBeGreaterThan(0);
    const extra = clone(real);
    (extra.migrations[1] as unknown as { definitions: Record<string, string> }).definitions["table:smuggled"] = "x";
    expect(batch.checkDefinitionCompleteness(extra).length).toBeGreaterThan(0);
  });
  it("the SHA-256 ledger anchor is the authoritative field; the manifest carries no MD5", () => {
    expect(real.ledgerAnchor.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(real)).not.toMatch(/md5/i);
  });
});

describe("existing guard dependency and phase-aware definitions are part of the reviewed manifest", () => {
  const bad = (mut: (m: Manifest) => void) => {
    const m = clone(real);
    mut(m);
    return batch.validateManifestShape(m, BATCH_ID);
  };
  const guard = () => real.migrations.find((m) => m.name === "20261207010001_outcome_learning_facts_guards")!;
  it("PLPGSQL_TRIGGER_GUARD pins the reviewed definition of each required function (body hash, security-definer, search_path, return type, language)", () => {
    const x = guard().exceptions![0] as unknown as { requiredFunctionDefinitions: Record<string, string>; requiresFunctions: string[] };
    expect(Object.keys(x.requiredFunctionDefinitions)).toEqual(x.requiresFunctions);
    expect(x.requiredFunctionDefinitions.owner_outcome_persistence_append_only).toMatch(/^sha256:[0-9a-f]{64}\|secdef:false\|config:search_path=pg_catalog, public, pg_temp\|returns:trigger\|lang:plpgsql$/);
    expect(bad((m) => { delete (m.migrations[4].exceptions![0] as Record<string, unknown>).requiredFunctionDefinitions; }).ok).toBe(false);
    expect(bad((m) => { (m.migrations[4].exceptions![0] as unknown as { requiredFunctionDefinitions: Record<string, string> }).requiredFunctionDefinitions.other_fn = "sha256:" + "0".repeat(64) + "|secdef:false|config:|returns:trigger|lang:plpgsql"; }).ok).toBe(false);
    expect(bad((m) => { (m.migrations[4].exceptions![0] as unknown as { requiredFunctionDefinitions: Record<string, string> }).requiredFunctionDefinitions.owner_outcome_persistence_append_only = "anything"; }).ok).toBe(false);
  });
  it("the dropped chain index has a reviewed definition (it must match until its dropping migration) and later legitimate changes are recorded in order", () => {
    const creator = real.migrations.find((m) => m.name === "20261212120000_delegated_task_process_link") as unknown as { definitions: Record<string, string> };
    expect(creator.definitions["index:delegated_tasks_workspace_id_process_execution_task_key_key"]).toMatch(/\|valid:true\|ready:true\|live:true$/);
    const withChanges = real.migrations.filter((m) => (m as unknown as { definitionChanges?: object }).definitionChanges);
    expect(withChanges.length).toBeGreaterThan(0);
    const m = clone(real);
    const w = m.migrations.find((x) => (x as unknown as { definitionChanges?: Record<string, { after: string }[]> }).definitionChanges)! as unknown as { name: string; definitionChanges: Record<string, { after: string; definition: string }[]> };
    const k = Object.keys(w.definitionChanges)[0];
    w.definitionChanges[k][0].after = w.name; // not later than its own creator
    expect(batch.checkDefinitionCompleteness(m).length).toBeGreaterThan(0);
  });
  it("every trigger definition carries its enablement state and every index its validity, readiness and liveness", () => {
    const all = real.migrations.flatMap((m) => Object.entries((m as unknown as { definitions?: Record<string, string> }).definitions ?? {}));
    const trg = all.filter(([k]) => k.startsWith("trigger:"));
    const idx = all.filter(([k]) => k.startsWith("index:"));
    expect(trg.length).toBeGreaterThan(0);
    for (const [, v] of trg) expect(v).toMatch(/\|enabled:O$/);
    for (const [, v] of idx) expect(v).toMatch(/\|valid:true\|ready:true\|live:true$/);
  });
  it("phase-aware expectation: a later change applies only once the migration that made it is part of the applied prefix", () => {
    const i = real.migrations.findIndex((m) => (m as unknown as { definitionChanges?: object }).definitionChanges);
    const mig = real.migrations[i] as unknown as { definitions: Record<string, string>; definitionChanges: Record<string, { after: string; definition: string }[]> };
    const key = Object.keys(mig.definitionChanges)[0];
    const afterIdx = real.migrations.findIndex((m) => m.name === mig.definitionChanges[key][0].after);
    expect(batch.expectedDefinition(real, i, key, afterIdx)).toBe(mig.definitions[key]); // changing migration not applied yet
    expect(batch.expectedDefinition(real, i, key, afterIdx + 1)).toBe(mig.definitionChanges[key][0].definition);
  });
});

