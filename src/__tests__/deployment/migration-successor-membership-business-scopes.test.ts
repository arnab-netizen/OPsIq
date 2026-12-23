/**
 * Successor migration batch 2026-12-23-membership-business-scopes-1 (pure tests, no database). It is a SEPARATE reviewed batch that starts exactly
 * where the immutable Gate 2 batch (2026-12-17-complete-pending-chain-23) ends. The predecessor manifest is preserved byte-for-byte and its
 * refusal of an unexpected pending migration is a required property (negative control in migration-batch-chain-exceptions.test.ts and in the
 * [db] successor suite). The ledger anchor of the successor is an EXPECTED value computed from committed files, never an observed production ledger.
 */
import { describe, expect, it } from "vitest";
import { createHash } from "crypto";
import { readFileSync } from "fs";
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
type Manifest = { schemaVersion: number; batchId: string; description: string; predecessorBatchId?: string; ledgerAnchor: { count: number; sha256: string }; requiredExisting?: { kind: string; object: unknown; definition: string }[]; migrations: Mig[] };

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
  it("declares the pre-existing objects the foreign keys reference as REQUIRED, with their reviewed definitions", () => {
    expect(S.requiredExisting!.map((r) => `${r.kind}:${typeof r.object === "string" ? r.object : JSON.stringify(r.object)}`)).toEqual([
      'columns:{"table":"workspace_memberships","column":"workspace_id"}',
      'columns:{"table":"workspace_memberships","column":"user_id"}',
      'columns:{"table":"owner_businesses","column":"id"}',
      'columns:{"table":"owner_businesses","column":"workspace_id"}',
      'indexes:{"table":"workspace_memberships","name":"workspace_memberships_workspace_id_user_id_key"}',
      'indexes:{"table":"owner_businesses","name":"owner_businesses_id_workspace_id_key"}',
    ]);
    for (const r of S.requiredExisting!) expect(r.definition.length).toBeGreaterThan(0);
  });
});

describe("predecessor linkage (offline)", () => {
  it("the successor anchor is exactly the ledger the predecessor leaves behind: 216 rows, computed from the committed files (EXPECTED, not observed production state)", () => {
    expect(S.ledgerAnchor.count).toBe(216);
    expect(S.ledgerAnchor.count).toBe(P.ledgerAnchor.count + P.migrations.length);
    expect(batch.checkPredecessorLink(S, P, local)).toEqual([]);
    expect(S.description).toMatch(/EXPECTED/);
  });
  it("refuses a wrong anchor, a missing predecessor, a successor that does not sort after it and a changed predecessor chain", () => {
    const wrong = clone(S);
    wrong.ledgerAnchor.sha256 = "0".repeat(64);
    expect(batch.checkPredecessorLink(wrong, P, local).map((f: { code: string }) => f.code)).toContain("SUCCESSOR_ANCHOR_NOT_PREDECESSOR_POST_STATE");
    expect(batch.checkPredecessorLink(S, null, local)[0].code).toBe("PREDECESSOR_MISSING");
    const early = clone(S);
    early.migrations[0].name = "20261201000000_before_predecessor";
    expect(batch.checkPredecessorLink(early, P, local).map((f: { code: string }) => f.code)).toContain("SUCCESSOR_NOT_AFTER_PREDECESSOR");
    const altered = new Map(local);
    altered.set("20261217010000_governed_action_exposure", { sha256: "c".repeat(64), sql: "x" });
    expect(batch.checkPredecessorLink(S, P, altered).map((f: { code: string }) => f.code)).toContain("SUCCESSOR_ANCHOR_NOT_PREDECESSOR_POST_STATE");
    const missing = new Map(local);
    missing.delete("20261217010000_governed_action_exposure");
    expect(batch.checkPredecessorLink(S, P, missing).map((f: { code: string }) => f.code)).toContain("PREDECESSOR_CHAIN_MISMATCH");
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
