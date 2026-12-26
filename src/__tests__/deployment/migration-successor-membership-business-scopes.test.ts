/**
 * Successor migration batch 2026-12-23-membership-business-scopes-1 (pure tests, no database). It is a SEPARATE reviewed batch that starts exactly
 * where the immutable Gate 2 batch (2026-12-17-complete-pending-chain-23) ends. The predecessor manifest is preserved byte-for-byte and its
 * refusal of an unexpected pending migration is a required property (negative control in migration-batch-chain-exceptions.test.ts and in the
 * [db] successor suite). The ledger anchor of the successor is an EXPECTED value computed from committed files, never an observed production ledger.
 */
import { describe, expect, it } from "vitest";
import { createHash } from "crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
// @ts-expect-error -- plain ESM script without type declarations
import * as batch from "../../../scripts/release/migration-batch.mjs";
// @ts-expect-error -- plain ESM script without type declarations
import * as scan from "../../../scripts/release/migration-additive-scan.mjs";

const ROOT = join(__dirname, "../../..");
const PRED_ID = "2026-12-17-complete-pending-chain-23";
const ID = "2026-12-23-membership-business-scopes-1";
const NAME = "20261223000000_membership_business_scopes";
const PRED_FILE_SHA256 = "a60280f68714263858b0e756696dffba182aafdf7086b0f9571028d103dedcc1";

type Mig = { name: string; sha256: string; creates: Record<string, unknown[]>; definitions: Record<string, string>; rollbackSql: string; exceptions?: unknown[] };
type Manifest = { schemaVersion: number; batchId: string; description: string; predecessorBatchId?: string; predecessorManifestSha256?: string; ledgerAnchor: { count: number; sha256: string }; requiredExisting?: { kind: string; object: unknown; definition: string }[]; migrations: Mig[] };

const succ = batch.readManifest(ROOT, ID);
const pred = batch.readManifest(ROOT, PRED_ID);
const S = succ.manifest as Manifest;
const P = pred.manifest as Manifest;
const local: Map<string, { sha256: string | null; sql: string | null }> = batch.readLocalMigrations(ROOT);
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe("the original Gate 2 manifest is preserved", () => {
  it("is byte-identical to the reviewed file (sha256 pinned) and still lists exactly the 23 reviewed migrations with its 193-row anchor", () => {
    const bytes = readFileSync(join(ROOT, ".claude/production-migration-batches", `${PRED_ID}.json`));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(PRED_FILE_SHA256);
    expect(P.migrations).toHaveLength(23);
    expect(P.ledgerAnchor.count).toBe(193);
    expect(P.predecessorBatchId).toBeUndefined();
  });
});

describe("successor manifest identity and file checks", () => {
  it("loads, passes the strict v2 schema, lists exactly the one migration and carries no scanner exception", () => {
    expect(succ.ok).toBe(true);
    expect(S.schemaVersion).toBe(2);
    expect(S.predecessorBatchId).toBe(PRED_ID);
    expect(S.migrations.map((m) => m.name)).toEqual([NAME]);
    expect(S.migrations[0].exceptions).toBeUndefined();
    expect(batch.checkBatchFiles(S, local)).toEqual([]);
    expect(scan.scanAdditiveOnly(local.get(NAME)!.sql).ok).toBe(true);
  });
  it("pins the migration file sha256 and declares a reviewed definition for every created object (table, unique index, index, two composite foreign keys)", () => {
    expect(S.migrations[0].sha256).toBe(local.get(NAME)!.sha256);
    expect(Object.keys(S.migrations[0].definitions).sort()).toEqual([
      "constraint:membership_business_scopes.membership_business_scopes_business_id_workspace_id_fkey",
      "constraint:membership_business_scopes.membership_business_scopes_workspace_id_user_id_fkey",
      "index:membership_business_scopes_user_id_business_id_key",
      "index:membership_business_scopes_workspace_id_business_id_idx",
      "table:membership_business_scopes",
    ]);
    const d = S.migrations[0].definitions;
    expect(d["constraint:membership_business_scopes.membership_business_scopes_workspace_id_user_id_fkey"]).toBe("FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id) ON UPDATE CASCADE ON DELETE CASCADE");
    expect(d["constraint:membership_business_scopes.membership_business_scopes_business_id_workspace_id_fkey"]).toBe("FOREIGN KEY (business_id, workspace_id) REFERENCES owner_businesses(id, workspace_id) ON UPDATE CASCADE ON DELETE CASCADE");
    expect(d["index:membership_business_scopes_user_id_business_id_key"]).toMatch(/^CREATE UNIQUE INDEX .* \(user_id, business_id\)\|valid:true\|ready:true\|live:true$/);
  });
  it("is additive: the migration contains no destructive or data statement and no grant", () => {
    const sql = local.get(NAME)!.sql!.replace(/--.*$/gm, "").replace(/ON (DELETE|UPDATE) CASCADE/g, "");
    expect(sql).not.toMatch(/\b(DROP|DELETE|TRUNCATE|UPDATE|INSERT|GRANT|REVOKE|ALTER\s+TABLE\s+"(?!membership_business_scopes))/i);
  });
  it("declares the pre-existing objects the foreign keys reference, and the security-relevant predecessor definitions the successor policy reads, as REQUIRED", () => {
    const names = S.requiredExisting!.map((r) => `${r.kind}:${typeof r.object === "string" ? r.object : JSON.stringify(r.object)}`);
    expect(names.slice(0, 6)).toEqual([
      'columns:{"table":"workspace_memberships","column":"workspace_id"}',
      'columns:{"table":"workspace_memberships","column":"user_id"}',
      'columns:{"table":"owner_businesses","column":"id"}',
      'columns:{"table":"owner_businesses","column":"workspace_id"}',
      'indexes:{"table":"workspace_memberships","name":"workspace_memberships_workspace_id_user_id_key"}',
      'indexes:{"table":"owner_businesses","name":"owner_businesses_id_workspace_id_key"}',
    ]);
    // the membership lifecycle columns the policy reads (role, active, suspended, offboarded, reporting line), the business activity flag, the site-scope table it unions with,
    // and the primary keys / site-scope foreign key it relies on
    expect(names.slice(6)).toEqual([
      'columns:{"table":"workspace_memberships","column":"role"}',
      'columns:{"table":"workspace_memberships","column":"is_active"}',
      'columns:{"table":"workspace_memberships","column":"suspended_at"}',
      'columns:{"table":"workspace_memberships","column":"offboarded_at"}',
      'columns:{"table":"workspace_memberships","column":"manager_id"}',
      'columns:{"table":"owner_businesses","column":"is_active"}',
      "tables:membership_location_scopes",
      'constraints:{"table":"workspace_memberships","name":"workspace_memberships_pkey"}',
      'constraints:{"table":"owner_businesses","name":"owner_businesses_pkey"}',
      'constraints:{"table":"membership_location_scopes","name":"membership_location_scopes_location_id_fkey"}',
    ]);
    for (const r of S.requiredExisting!) expect(r.definition.length).toBeGreaterThan(0);
  });
  it("is bound to the exact predecessor manifest file (sha256 of its bytes), which is the reviewed Gate 2 file", () => {
    expect(S.predecessorManifestSha256).toBe(PRED_FILE_SHA256);
    expect(pred.sha256).toBe(PRED_FILE_SHA256);
  });
});

describe("predecessor linkage (offline)", () => {
  it("the successor anchor is exactly the ledger the predecessor leaves behind: 216 rows, computed from the committed files (EXPECTED, not observed production state)", () => {
    expect(S.ledgerAnchor.count).toBe(216);
    expect(S.ledgerAnchor.count).toBe(P.ledgerAnchor.count + P.migrations.length);
    expect(batch.checkPredecessorLink(S, P, local, pred.sha256)).toEqual([]);
    expect(S.description).toMatch(/EXPECTED/);
  });
  it("refuses a wrong anchor, a missing predecessor, a successor that does not sort after it and a changed predecessor chain", () => {
    const wrong = clone(S);
    wrong.ledgerAnchor.sha256 = "0".repeat(64);
    expect(batch.checkPredecessorLink(wrong, P, local, pred.sha256).map((f: { code: string }) => f.code)).toContain("SUCCESSOR_ANCHOR_NOT_PREDECESSOR_POST_STATE");
    expect(batch.checkPredecessorLink(S, null, local, pred.sha256)[0].code).toBe("PREDECESSOR_MISSING");
    const early = clone(S);
    early.migrations[0].name = "20261201000000_before_predecessor";
    expect(batch.checkPredecessorLink(early, P, local, pred.sha256).map((f: { code: string }) => f.code)).toContain("SUCCESSOR_NOT_AFTER_PREDECESSOR");
    const altered = new Map(local);
    altered.set("20261217010000_governed_action_exposure", { sha256: "c".repeat(64), sql: "x" });
    expect(batch.checkPredecessorLink(S, P, altered, pred.sha256).map((f: { code: string }) => f.code)).toContain("SUCCESSOR_ANCHOR_NOT_PREDECESSOR_POST_STATE");
    const missing = new Map(local);
    missing.delete("20261217010000_governed_action_exposure");
    expect(batch.checkPredecessorLink(S, P, missing, pred.sha256).map((f: { code: string }) => f.code)).toContain("PREDECESSOR_CHAIN_MISMATCH");
  });
  it("the new optional fields exist only in schemaVersion 2 and are strictly validated", () => {
    const bad = (mut: (m: Manifest) => void) => {
      const m = clone(S);
      mut(m);
      const r = batch.validateManifestShape(m, ID);
      expect(r.ok).toBe(false);
      return r.errors.join(" | ");
    };
    expect(bad((m) => { m.schemaVersion = 1; })).toMatch(/unexpected top-level field/);
    expect(bad((m) => { m.predecessorBatchId = ID; })).toMatch(/predecessorBatchId/);
    expect(bad((m) => { m.predecessorBatchId = "BAD ID"; })).toMatch(/predecessorBatchId/);
    expect(bad((m) => { m.requiredExisting = []; })).toMatch(/requiredExisting/);
    expect(bad((m) => { (m.requiredExisting![0] as Record<string, unknown>).any = 1; })).toMatch(/requiredExisting\[0\]/);
    expect(bad((m) => { m.requiredExisting![4].object = { table: "t", name: "x; DROP" }; })).toMatch(/malformed/);
    expect(bad((m) => { m.requiredExisting![0].kind = "functions"; })).toMatch(/requiredExisting\[0\]/);
  });
});

describe("tampering with the successor is refused by the canonical file gate", () => {
  const fails = (mut: (m: Manifest) => void) => {
    const m = clone(S);
    mut(m);
    return batch.checkBatchFiles(m, local) as { code: string }[];
  };
  it("a changed checksum, a changed object list and a missing definition are refused", () => {
    expect(fails((m) => { m.migrations[0].sha256 = "a".repeat(64); }).map((f) => f.code)).toContain("MIGRATION_SHA256_MISMATCH");
    expect(fails((m) => { (m.migrations[0].creates.tables as string[]).push("extra"); }).map((f) => f.code)).toContain("MANIFEST_OBJECTS_MISMATCH");
    expect(fails((m) => { delete m.migrations[0].definitions["table:membership_business_scopes"]; }).map((f) => f.code)).toContain("MANIFEST_DEFINITIONS_INCOMPLETE");
  });
  it("a missing migration file is refused", () => {
    const m = clone(S);
    const without = new Map(local);
    without.delete(NAME);
    expect((batch.checkBatchFiles(m, without) as { code: string }[]).map((f) => f.code)).toContain("MIGRATION_FILE_MISSING");
  });
  it("an exception is never needed and none may be smuggled in: the unmodified additive-only scanner accepts the file", () => {
    expect(scan.scanAdditiveOnly(local.get(NAME)!.sql).violations).toEqual([]);
    const withExc = clone(S);
    (withExc.migrations[0] as Mig).exceptions = [{ kind: "LITERAL_DEFAULT_EXPR", statementSha256: "d".repeat(64), expr: "gen_random_uuid()", justification: "x".repeat(40) }];
    expect((batch.checkBatchFiles(withExc, local) as { code: string }[]).length).toBeGreaterThan(0);
  });
});

describe("owner authorization and execution boundaries stay in the single canonical workflow", () => {
  const wf = readFileSync(join(ROOT, ".github/workflows/migrate-production.yml"), "utf8");
  it("a production migration still needs the protected environment, the exact reviewed main SHA, the exact database host and the batch preflight; there is no second workflow", () => {
    expect(wf).toMatch(/environment: production-operator/);
    expect(wf).toMatch(/Assert checked-out HEAD equals the reviewed expected_main_sha/);
    expect(wf).toMatch(/validate-expected-db-host\.mjs/);
    expect(wf).toMatch(/MAIN_BATCH preflight \(read-only, fail-closed/);
    expect(wf).toMatch(/postverify/);
  });
});

describe("predecessor binding, chain walk and manifest identity (positive and negative controls)", () => {
  const DIR = ".claude/production-migration-batches";
  const codes = (f: { code: string }[]) => f.map((x) => x.code);
  const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
  /** a disposable repository root holding the given manifest files (name -> object | raw text) */
  const root = (files: Record<string, unknown>) => {
    const r = mkdtempSync(join(tmpdir(), "mb-chain-"));
    mkdirSync(join(r, DIR), { recursive: true });
    for (const [n, v] of Object.entries(files)) writeFileSync(join(r, DIR, `${n}.json`), typeof v === "string" ? v : JSON.stringify(v, null, 1));
    return r;
  };
  const node = (id: string, predecessor?: string, predecessorSha?: string) => {
    const m = clone(S) as Manifest;
    m.batchId = id; m.requiredExisting = undefined; delete m.requiredExisting;
    if (predecessor) { m.predecessorBatchId = predecessor; m.predecessorManifestSha256 = predecessorSha ?? "0".repeat(64); } else { delete m.predecessorBatchId; delete m.predecessorManifestSha256; }
    return m;
  };
  const withRoot = <T,>(files: Record<string, unknown>, fn: (r: string) => T): T => { const r = root(files); try { return fn(r); } finally { rmSync(r, { recursive: true, force: true }); } };

  it("positive: the real two-link chain and the real manifest directory are accepted", () => {
    expect(batch.checkPredecessorChain(ROOT, S)).toEqual([]);
    expect(batch.checkManifestIdentities(ROOT)).toEqual([]);
  });
  it("a successor that names a predecessor without a bound digest, or a digest without a predecessor, is invalid; historical manifests without a predecessor are unaffected", () => {
    const noDigest = clone(S); delete noDigest.predecessorManifestSha256;
    expect(batch.validateManifestShape(noDigest, ID).errors.join("|")).toMatch(/predecessorManifestSha256/);
    const badDigest = clone(S); badDigest.predecessorManifestSha256 = "xyz";
    expect(batch.validateManifestShape(badDigest, ID).ok).toBe(false);
    const orphan = clone(S); delete orphan.predecessorBatchId;
    expect(batch.validateManifestShape(orphan, ID).errors.join("|")).toMatch(/only valid together with predecessorBatchId/);
    expect(batch.validateManifestShape(P, PRED_ID).ok).toBe(true);
    expect(batch.validateManifestShape({ ...clone(P), schemaVersion: 1, predecessorManifestSha256: PRED_FILE_SHA256 }, PRED_ID).ok).toBe(false);
  });
  it("the link check fails closed: missing declared binding, missing computed digest, wrong digest and an identity mismatch are each refused", () => {
    const unbound = clone(S); delete unbound.predecessorManifestSha256;
    expect(codes(batch.checkPredecessorLink(unbound, P, local, pred.sha256))).toEqual(["PREDECESSOR_BINDING_MISSING"]);
    expect(codes(batch.checkPredecessorLink(S, P, local, undefined))).toEqual(["PREDECESSOR_BINDING_MISMATCH"]);
    expect(codes(batch.checkPredecessorLink(S, P, local, "f".repeat(64)))).toEqual(["PREDECESSOR_BINDING_MISMATCH"]);
    const renamed = clone(P); renamed.batchId = "2026-12-17-other-batch";
    expect(codes(batch.checkPredecessorLink(S, renamed, local, pred.sha256))).toEqual(["PREDECESSOR_IDENTITY_MISMATCH"]);
  });
  it("substitution: a same-named predecessor with different bytes does not satisfy the bound link, in the walk or in the loaded file", () => {
    const real = readFileSync(join(ROOT, DIR, `${PRED_ID}.json`), "utf8");
    // a byte-different (whitespace-only) replacement of the reviewed predecessor
    const swapped = real.replace(/\n$/, "") + "\n\n";
    withRoot({ [PRED_ID]: swapped, [ID]: S }, (r) => {
      expect(batch.readManifest(r, PRED_ID).sha256).not.toBe(PRED_FILE_SHA256);
      expect(codes(batch.checkPredecessorChain(r, S))).toContain("PREDECESSOR_BINDING_MISMATCH");
    });
    withRoot({ [PRED_ID]: real, [ID]: S }, (r) => expect(batch.checkPredecessorChain(r, S)).toEqual([]));
  });
  it("a missing predecessor, a two-link cycle and a three-link cycle are refused (self reference is already a shape error)", () => {
    withRoot({ "c-batch-tre": node("c-batch-tre", "ghost-batch-x") }, (r) => expect(codes(batch.checkPredecessorChain(r, batch.readManifest(r, "c-batch-tre").manifest))).toEqual(["PREDECESSOR_MISSING"]));
    const two = (r: string) => batch.readManifest(r, "a-batch-one").manifest;
    const aOnB = node("a-batch-one", "b-batch-two"); const bOnA = node("b-batch-two", "a-batch-one");
    const f2 = { "a-batch-one": aOnB, "b-batch-two": bOnA };
    withRoot(f2, (r) => expect(codes(batch.checkPredecessorChain(r, two(r)))).toContain("PREDECESSOR_CYCLE"));
    const f3 = { "a-batch-one": node("a-batch-one", "b-batch-two"), "b-batch-two": node("b-batch-two", "c-batch-tre"), "c-batch-tre": node("c-batch-tre", "a-batch-one") };
    withRoot(f3, (r) => expect(codes(batch.checkPredecessorChain(r, two(r)))).toContain("PREDECESSOR_CYCLE"));
    const self = clone(S); self.predecessorBatchId = ID;
    expect(batch.validateManifestShape(self, ID).ok).toBe(false);
  });
  it("an over-long chain is refused", () => {
    const files: Record<string, unknown> = {};
    const n = batch.MAX_PREDECESSOR_CHAIN + 4;
    for (let i = 0; i < n; i++) files[`chain-batch-${String(i).padStart(2, "0")}`] = node(`chain-batch-${String(i).padStart(2, "0")}`, i + 1 < n ? `chain-batch-${String(i + 1).padStart(2, "0")}` : undefined);
    withRoot(files, (r) => expect(codes(batch.checkPredecessorChain(r, batch.readManifest(r, "chain-batch-00").manifest))).toContain("PREDECESSOR_CHAIN_TOO_LONG"));
  });
  it("ambiguous manifest identity is refused: a file whose declared batchId is not its name, a duplicate declaration and unreadable JSON", () => {
    withRoot({ "x-batch-one": node("y-batch-two") }, (r) => expect(codes(batch.checkManifestIdentities(r))).toEqual(["MANIFEST_IDENTITY_AMBIGUOUS"]));
    withRoot({ "x-batch-one": node("x-batch-one"), "z-batch-dup": node("x-batch-one") }, (r) => expect(batch.checkManifestIdentities(r).map((f: { detail: string }) => f.detail).join("|")).toMatch(/declared by/));
    withRoot({ "x-batch-one": "{ not json" }, (r) => expect(codes(batch.checkManifestIdentities(r))).toEqual(["MANIFEST_IDENTITY_AMBIGUOUS"]));
    withRoot({ "x-batch-one": node("x-batch-one") }, (r) => expect(batch.checkManifestIdentities(r)).toEqual([]));
  });
});

describe("required-object verification covers constraints, triggers, functions and types and ignores physical column order", () => {
  const withReq = (kind: string, object: unknown, definition = "d") => { const m = clone(S); m.requiredExisting = [{ kind, object, definition } as never]; return batch.validateManifestShape(m, ID); };
  it("accepts every supported kind with its object shape and refuses malformed objects and unknown kinds", () => {
    expect(withReq("triggers", { table: "audit_events", name: "audit_events_guard" }).ok).toBe(true);
    expect(withReq("functions", "audit_guard_fn").ok).toBe(true);
    expect(withReq("types", "SomeEnum").ok).toBe(true);
    expect(withReq("constraints", { table: "t", name: "c" }).ok).toBe(true);
    expect(withReq("triggers", "not_an_object").ok).toBe(false);
    expect(withReq("functions", { table: "t" }).ok).toBe(false);
    expect(withReq("types", "x; DROP").ok).toBe(false);
    expect(withReq("grants", "t").ok).toBe(false);
  });
  it("a REQUIRED table definition is independent of the physical column order; the default (historical, immutable manifests) keeps physical order", async () => {
    const rows = [{ name: "b", type: "text", notnull: true, dflt: null }, { name: "a", type: "uuid", notnull: false, dflt: null }, { name: "c", type: "int", notnull: true, dflt: "0" }];
    const clientWith = (order: number[]) => ({ query: async () => ({ rowCount: 3, rows: order.map((i) => rows[i]) }) });
    const o = { canonicalColumnOrder: true };
    const d1 = await batch.readObjectDefinition(clientWith([0, 1, 2]), "tables", "t", o);
    const d2 = await batch.readObjectDefinition(clientWith([2, 0, 1]), "tables", "t", o);
    expect(d1).toBe(d2);
    expect(d1).toBe("a uuid NULL; b text NOT NULL; c int NOT NULL 0");
    const changed = await batch.readObjectDefinition({ query: async () => ({ rowCount: 3, rows: [rows[0], { ...rows[1], type: "text" }, rows[2]] }) }, "tables", "t", o);
    expect(changed).not.toBe(d1);
    // historical manifests pin physical order: unchanged default behaviour
    expect(await batch.readObjectDefinition(clientWith([0, 1, 2]), "tables", "t")).toBe("b text NOT NULL; a uuid NULL; c int NOT NULL 0");
    expect(await batch.readObjectDefinition(clientWith([2, 0, 1]), "tables", "t")).toBe("c int NOT NULL 0; b text NOT NULL; a uuid NULL");
    // and the live requirement check uses the canonical order
    const m = clone(S); m.requiredExisting = [{ kind: "tables", object: "t", definition: d1 } as never];
    expect(await batch.findRequiredExistingMismatches(clientWith([2, 0, 1]), m)).toEqual([]);
  });
  it("a manifest requirement whose live definition differs is reported (missing and altered objects both block)", async () => {
    const m = clone(S); m.requiredExisting = [{ kind: "functions", object: "audit_guard_fn", definition: "sha256:aaa|secdef:false|config:|returns:trigger|lang:plpgsql" } as never];
    const client = (def: string | null) => ({ query: async () => (def === null ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [{ src: def, sd: false, cfg: null, ret: "trigger", lang: "plpgsql" }] }) });
    expect((await batch.findRequiredExistingMismatches(client(null), m))[0]).toMatch(/is missing/);
    expect((await batch.findRequiredExistingMismatches(client("body"), m))[0]).toMatch(/differs from its reviewed definition/);
  });
});
