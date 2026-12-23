#!/usr/bin/env node
/**
 * Governed production BATCH migration gates (MAIN_BATCH mode of .github/workflows/migrate-production.yml).
 *
 * Why this exists: the single-migration MAIN gate (scripts/classify-migrate-status.mjs) refuses any state with more
 * than one pending migration, so a production database that is several migrations behind main could never be
 * brought current through the governed path. This script lets an ordered, version-controlled, PR-reviewed batch
 * (.claude/production-migration-batches/<batch_id>.json) be applied by the SAME `prisma migrate deploy` step, after
 * a fail-closed proof that exactly that batch -- and nothing else -- is pending.
 *
 * Subcommands (all database reads are parameterized or fixed SELECTs inside BEGIN READ ONLY; no statement text is
 * ever built from the manifest, the ledger or an input; no arbitrary SQL):
 *   preflight       offline manifest + migration-file + additive-scan checks, then the live ledger classification
 *                   (FRESH or RESUME), the object pre-existence check and the recovery-point record. Writes
 *                   batch-preflight.json and batch-recovery-point.json into OUTPUT_DIR.
 *   status-crosscheck  prisma's own `migrate status` output must list exactly the expected pending names.
 *   postverify      after `prisma migrate deploy`: ledger == pre-batch anchor + batch exactly, every migration
 *                   finished with a matching checksum, every expected object present.
 *
 * Environment: DATABASE_URL (the production operator URL), BATCH_ID, OUTPUT_DIR (default .), and for
 * status-crosscheck STATUS_EXIT / STATUS_OUTPUT. PGOPTIONS="-c default_transaction_read_only=on" must be set by the
 * caller; the script verifies the session really is read-only and refuses otherwise.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RELAXABLE_DEFAULT_EXPRS, scanTriggerGuardFile, scanWithExceptions } from "./migration-additive-scan.mjs";

export const BATCH_SIZE_CAP = 10;
/** A schemaVersion 2 manifest may carry one reviewed pending chain of up to this many migrations (exact pending-set / resumable-suffix rules unchanged). */
export const BATCH_SIZE_CAP_V2 = 25;
const FUNCTION_DEFINITION_PATTERN = /^sha256:[0-9a-f]{64}\|secdef:(true|false)\|config:[^|]*\|returns:[a-z_ ]+\|lang:[a-z_]+$/;
/** Pre-existing object kinds a v2 manifest may declare REQUIRED (each has a canonical catalog reader in readObjectDefinition). */
export const REQUIRED_EXISTING_KINDS = ["tables", "columns", "indexes", "constraints", "triggers", "functions", "types"];
/** A predecessor chain longer than this is refused (bounds the walk; the approved chain has two links). */
export const MAX_PREDECESSOR_CHAIN = 16;
export const EXCEPTION_KINDS = ["LITERAL_DEFAULT_EXPR", "VALIDATED_CONSTRAINT", "DROP_CHAIN_INDEX", "PLPGSQL_TRIGGER_GUARD"];
export const MAX_ROW_CEILING = 100000;
export const MANIFEST_DIR = ".claude/production-migration-batches";
export const BATCH_ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const MIGRATION_NAME_PATTERN = /^[0-9]{14}_[a-zA-Z0-9_]+$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const IDENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

export const sha256Hex = (bufOrText) => createHash("sha256").update(bufOrText).digest("hex");
const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** sha256 over the ordered "name|checksum" lines of a ledger (byte order of names, "\n"-joined, no trailing newline). */
export function ledgerAnchor(rows) {
  const lines = [...rows].sort((a, b) => byteOrder(a.name, b.name)).map((r) => `${r.name}|${r.checksum}`);
  return { count: lines.length, sha256: sha256Hex(lines.join("\n")) };
}

// ─── manifest ────────────────────────────────────────────────────────────────

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function checkNames(list, what, shape, errors) {
  if (!Array.isArray(list)) {
    errors.push(`${what} must be an array`);
    return;
  }
  for (const [i, item] of list.entries()) {
    if (!isObj(item)) {
      errors.push(`${what}[${i}] must be an object`);
      continue;
    }
    for (const f of Object.keys(item)) if (!shape.includes(f)) errors.push(`${what}[${i}] has unexpected field '${f}'`);
  }
}

const RECOVERY_CLASSES = ["TRANSACTIONAL_ROLLBACK_N_A", "FORWARD_REPAIR_SAFE", "SNAPSHOT_RESTORE_ONLY"];

/** Strict shape of one migration's reviewed exceptions (schemaVersion 2). Pure; semantic checks are in checkBatchFiles / the DB preflight. */
function validateExceptions(mig, at, errors) {
  if (mig.recoveryClass !== undefined && !RECOVERY_CLASSES.includes(mig.recoveryClass)) errors.push(`${at}.recoveryClass must be one of ${RECOVERY_CLASSES.join(", ")}`);
  if (mig.exceptions === undefined) return;
  if (!Array.isArray(mig.exceptions) || mig.exceptions.length === 0) {
    errors.push(`${at}.exceptions must be a non-empty array when present`);
    return;
  }
  const fieldsByKind = {
    LITERAL_DEFAULT_EXPR: ["kind", "statementSha256", "expr", "justification"],
    VALIDATED_CONSTRAINT: ["kind", "statementSha256", "table", "maxRows", "justification"],
    DROP_CHAIN_INDEX: ["kind", "statementSha256", "index", "justification"],
    PLPGSQL_TRIGGER_GUARD: ["kind", "requiresFunctions", "requiredFunctionDefinitions", "justification"],
  };
  for (const [j, x] of mig.exceptions.entries()) {
    const ax = `${at}.exceptions[${j}]`;
    if (!isObj(x) || !EXCEPTION_KINDS.includes(x.kind)) {
      errors.push(`${ax}.kind must be one of ${EXCEPTION_KINDS.join(", ")}`);
      continue;
    }
    for (const k of Object.keys(x)) if (!fieldsByKind[x.kind].includes(k)) errors.push(`${ax} has unexpected field '${k}'`);
    if (typeof x.justification !== "string" || x.justification.trim().length < 30) errors.push(`${ax}.justification (at least 30 characters) is required`);
    if (x.kind !== "PLPGSQL_TRIGGER_GUARD" && (typeof x.statementSha256 !== "string" || !SHA256_PATTERN.test(x.statementSha256))) errors.push(`${ax}.statementSha256 must be 64 lowercase hex`);
    if (x.kind === "LITERAL_DEFAULT_EXPR" && !RELAXABLE_DEFAULT_EXPRS.includes(x.expr)) errors.push(`${ax}.expr must be one of ${RELAXABLE_DEFAULT_EXPRS.join(" | ")}`);
    if (x.kind === "VALIDATED_CONSTRAINT") {
      if (typeof x.table !== "string" || !IDENT_PATTERN.test(x.table)) errors.push(`${ax}.table is malformed`);
      if (!Number.isInteger(x.maxRows) || x.maxRows < 0 || x.maxRows > MAX_ROW_CEILING) errors.push(`${ax}.maxRows must be an integer 0..${MAX_ROW_CEILING}`);
    }
    if (x.kind === "DROP_CHAIN_INDEX" && (typeof x.index !== "string" || !IDENT_PATTERN.test(x.index))) errors.push(`${ax}.index is malformed`);
    if (x.kind === "PLPGSQL_TRIGGER_GUARD") {
      if (mig.exceptions.length !== 1) errors.push(`${ax}: a PLPGSQL_TRIGGER_GUARD migration carries no other exception`);
      if (!Array.isArray(x.requiresFunctions) || x.requiresFunctions.some((f) => typeof f !== "string" || !IDENT_PATTERN.test(f))) errors.push(`${ax}.requiresFunctions must be an array of function names`);
      else if (!isObj(x.requiredFunctionDefinitions) || [...Object.keys(x.requiredFunctionDefinitions)].sort().join() !== [...x.requiresFunctions].sort().join()
        || Object.values(x.requiredFunctionDefinitions).some((d) => typeof d !== "string" || !FUNCTION_DEFINITION_PATTERN.test(d))) {
        errors.push(`${ax}.requiredFunctionDefinitions must give the reviewed definition (sha256 of body, security-definer flag, search_path, return type, language) of exactly each required function`);
      }
    }
  }
}

/** Strict structural validation of a manifest (unknown fields rejected). Returns { ok, errors }. */
export function validateManifestShape(m, expectedBatchId) {
  const errors = [];
  if (!isObj(m)) return { ok: false, errors: ["manifest must be a JSON object"] };
  const v2 = m.schemaVersion === 2;
  const allowed = ["schemaVersion", "batchId", "description", "ledgerAnchor", "migrations", ...(v2 ? ["predecessorBatchId", "predecessorManifestSha256", "requiredExisting"] : [])];
  for (const k of Object.keys(m)) if (!allowed.includes(k)) errors.push(`unexpected top-level field '${k}'`);
  if (m.schemaVersion !== 1 && m.schemaVersion !== 2) errors.push("schemaVersion must be 1 or 2");
  if (m.predecessorBatchId !== undefined && (typeof m.predecessorBatchId !== "string" || !BATCH_ID_PATTERN.test(m.predecessorBatchId) || m.predecessorBatchId === m.batchId)) {
    errors.push("predecessorBatchId must be the id of ANOTHER batch");
  }
  // A successor is bound to its predecessor's EXACT manifest bytes, not merely its name: a same-named replacement must not satisfy the link.
  if (m.predecessorBatchId !== undefined && !SHA256_PATTERN.test(m.predecessorManifestSha256 ?? "")) errors.push("a manifest with predecessorBatchId must carry predecessorManifestSha256 (64 hex): the sha256 of the predecessor manifest file");
  if (m.predecessorBatchId === undefined && m.predecessorManifestSha256 !== undefined) errors.push("predecessorManifestSha256 is only valid together with predecessorBatchId");
  if (m.requiredExisting !== undefined) {
    if (!Array.isArray(m.requiredExisting) || m.requiredExisting.length === 0) errors.push("requiredExisting must be a non-empty array when present");
    else for (const [i, r] of m.requiredExisting.entries()) {
      const at = `requiredExisting[${i}]`;
      if (!isObj(r) || Object.keys(r).sort().join() !== "definition,kind,object" || !REQUIRED_EXISTING_KINDS.includes(r.kind) || typeof r.definition !== "string" || r.definition.length === 0 || r.definition.length > 4000) {
        errors.push(`${at} must be exactly { kind: ${REQUIRED_EXISTING_KINDS.join("|")}, object, definition }`);
        continue;
      }
      const o = r.object;
      const okObj = r.kind === "tables" || r.kind === "functions" || r.kind === "types" ? typeof o === "string" && IDENT_PATTERN.test(o)
        : isObj(o) && Object.keys(o).sort().join() === (r.kind === "columns" ? "column,table" : "name,table") && Object.values(o).every((v) => typeof v === "string" && IDENT_PATTERN.test(v));
      if (!okObj) errors.push(`${at}.object is malformed for kind ${r.kind}`);
    }
  }
  if (typeof m.batchId !== "string" || !BATCH_ID_PATTERN.test(m.batchId)) errors.push("batchId is missing or malformed");
  else if (expectedBatchId !== undefined && m.batchId !== expectedBatchId) errors.push("batchId does not equal the requested batch_id");
  if (typeof m.description !== "string" || m.description.length < 10) errors.push("description is required");
  if (!isObj(m.ledgerAnchor) || !Number.isInteger(m.ledgerAnchor.count) || m.ledgerAnchor.count < 1 || !SHA256_PATTERN.test(m.ledgerAnchor.sha256 ?? "")) {
    errors.push("ledgerAnchor must be { count: positive integer, sha256: 64 hex }");
  } else for (const k of Object.keys(m.ledgerAnchor)) if (!["count", "sha256"].includes(k)) errors.push(`ledgerAnchor has unexpected field '${k}'`);
  if (!Array.isArray(m.migrations) || m.migrations.length === 0) errors.push("migrations must be a non-empty array");
  else {
    const cap = v2 ? BATCH_SIZE_CAP_V2 : BATCH_SIZE_CAP;
    if (m.migrations.length > cap) errors.push(`batch size ${m.migrations.length} exceeds the cap of ${cap}`);
    const seen = new Set();
    let prev = "";
    for (const [i, mig] of m.migrations.entries()) {
      const at = `migrations[${i}]`;
      if (!isObj(mig)) {
        errors.push(`${at} must be an object`);
        continue;
      }
      for (const k of Object.keys(mig)) if (!["name", "sha256", "creates", "rollbackSql", ...(v2 ? ["exceptions", "recoveryClass", "definitions", "definitionChanges"] : [])].includes(k)) errors.push(`${at} has unexpected field '${k}'`);
      if (typeof mig.name !== "string" || !MIGRATION_NAME_PATTERN.test(mig.name)) errors.push(`${at}.name is malformed`);
      else {
        if (seen.has(mig.name)) errors.push(`${at}.name '${mig.name}' is duplicated`);
        seen.add(mig.name);
        if (prev && byteOrder(prev, mig.name) >= 0) errors.push(`${at}.name '${mig.name}' is not in strictly ascending timestamp order`);
        prev = mig.name;
      }
      if (typeof mig.sha256 !== "string" || !SHA256_PATTERN.test(mig.sha256)) errors.push(`${at}.sha256 must be 64 lowercase hex`);
      if (typeof mig.rollbackSql !== "string" || mig.rollbackSql.trim().length < 10) {
        errors.push(`${at}.rollbackSql (documentation only, never auto-executed) is required`);
      }
      if (!isObj(mig.creates)) {
        errors.push(`${at}.creates must be an object`);
        continue;
      }
      for (const k of Object.keys(mig.creates)) if (!["tables", "columns", "indexes", "types", "constraints", ...(v2 ? ["functions", "triggers"] : [])].includes(k)) errors.push(`${at}.creates has unexpected field '${k}'`);
      const c = mig.creates;
      for (const t of c.tables ?? []) if (typeof t !== "string" || !IDENT_PATTERN.test(t)) errors.push(`${at}.creates.tables has a malformed name`);
      for (const t of c.types ?? []) if (typeof t !== "string" || !IDENT_PATTERN.test(t)) errors.push(`${at}.creates.types has a malformed name`);
      checkNames(c.columns ?? [], `${at}.creates.columns`, ["table", "column", "nullable"], errors);
      checkNames(c.indexes ?? [], `${at}.creates.indexes`, ["table", "name", "unique"], errors);
      checkNames(c.constraints ?? [], `${at}.creates.constraints`, ["table", "name"], errors);
      for (const x of [...(c.columns ?? []), ...(c.indexes ?? []), ...(c.constraints ?? [])]) {
        for (const f of ["table", "column", "name"]) if (f in x && (typeof x[f] !== "string" || !IDENT_PATTERN.test(x[f]))) errors.push(`${at}.creates has a malformed ${f}`);
      }
      for (const t of c.functions ?? []) if (typeof t !== "string" || !IDENT_PATTERN.test(t)) errors.push(`${at}.creates.functions has a malformed name`);
      checkNames(c.triggers ?? [], `${at}.creates.triggers`, ["table", "name"], errors);
      for (const x of c.triggers ?? []) for (const f of ["table", "name"]) if (typeof x?.[f] !== "string" || !IDENT_PATTERN.test(x[f])) errors.push(`${at}.creates.triggers has a malformed ${f}`);
      if (v2) validateExceptions(mig, at, errors);
      if (mig.definitionChanges !== undefined) {
        if (!isObj(mig.definitionChanges)) errors.push(`${at}.definitionChanges must be an object`);
        else for (const [k, list] of Object.entries(mig.definitionChanges)) {
          if (!Array.isArray(list) || list.length === 0) { errors.push(`${at}.definitionChanges['${k.slice(0, 40)}'] must be a non-empty array`); continue; }
          for (const ch of list) if (!isObj(ch) || Object.keys(ch).sort().join() !== "after,definition" || typeof ch.after !== "string" || !MIGRATION_NAME_PATTERN.test(ch.after) || typeof ch.definition !== "string" || ch.definition.length === 0 || ch.definition.length > 4000) errors.push(`${at}.definitionChanges['${k.slice(0, 40)}'] has a malformed entry`);
        }
      }
      if (mig.definitions !== undefined) {
        if (!isObj(mig.definitions) || Object.keys(mig.definitions).length === 0) errors.push(`${at}.definitions must be a non-empty object when present`);
        else for (const [k, v] of Object.entries(mig.definitions)) if (typeof v !== "string" || v.length === 0 || v.length > 4000 || !/^(table|column|index|constraint|function|trigger|type):/.test(k)) errors.push(`${at}.definitions has a malformed entry '${k.slice(0, 40)}'`);
      }
      const total = ["tables", "columns", "indexes", "types", "constraints", "functions", "triggers"].reduce((a, k) => a + (c[k]?.length ?? 0), 0);
      if (total === 0) errors.push(`${at}.creates lists no object`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Canonical (sorted, defaulted) form of a creates object for equality comparison. */
export function canonicalCreates(c) {
  const norm = (arr, f) => [...(arr ?? [])].map(f).sort();
  return JSON.stringify({
    tables: norm(c.tables, (x) => x),
    columns: norm(c.columns, (x) => `${x.table}.${x.column}.${x.nullable === false ? "notnull" : "null"}`),
    indexes: norm(c.indexes, (x) => `${x.table}.${x.name}.${x.unique ? "unique" : "plain"}`),
    types: norm(c.types, (x) => x),
    constraints: norm(c.constraints, (x) => `${x.table}.${x.name}`),
    functions: norm(c.functions, (x) => x),
    triggers: norm(c.triggers, (x) => `${x.table}.${x.name}`),
  });
}

export function readManifest(repoRoot, batchId) {
  if (!BATCH_ID_PATTERN.test(batchId ?? "")) return { ok: false, errors: ["batch_id is malformed"] };
  const path = join(repoRoot, MANIFEST_DIR, `${batchId}.json`);
  if (!existsSync(path)) return { ok: false, errors: [`manifest ${MANIFEST_DIR}/${batchId}.json does not exist in the checked-out main`] };
  let manifest;
  let sha256;
  try {
    const raw = readFileSync(path);
    sha256 = sha256Hex(raw);
    manifest = JSON.parse(raw.toString("utf8"));
  } catch {
    return { ok: false, errors: ["manifest is not valid JSON"] };
  }
  const shape = validateManifestShape(manifest, batchId);
  return shape.ok ? { ok: true, manifest, path, sha256 } : { ok: false, errors: shape.errors };
}

/** Committed migration folders: Map name -> { sha256, sql }. Folders without migration.sql are returned with sha256 null. */
export function readLocalMigrations(repoRoot) {
  const dir = join(repoRoot, "prisma", "migrations");
  const out = new Map();
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const p = join(dir, e.name, "migration.sql");
    if (!existsSync(p)) out.set(e.name, { sha256: null, sql: null });
    else {
      const buf = readFileSync(p);
      out.set(e.name, { sha256: sha256Hex(buf), sql: buf.toString("utf8") });
    }
  }
  return out;
}

/**
 * Offline checks that need no database: every batch migration exists in main, its sha256 equals the manifest's,
 * it passes the additive-only scan, and the objects it really creates equal the manifest's "creates".
 */
export function checkBatchFiles(manifest, local) {
  const failures = [];
  const createdIndexesBefore = new Set();
  for (const mig of manifest.migrations) {
    const f = local.get(mig.name);
    const created = new Set(createdIndexesBefore);
    for (const ix of mig.creates.indexes ?? []) createdIndexesBefore.add(ix.name);
    if (!f || f.sha256 === null) {
      failures.push({ code: "MIGRATION_FILE_MISSING", detail: `${mig.name} is not a migration folder with migration.sql in main` });
      continue;
    }
    if (f.sha256 !== mig.sha256) failures.push({ code: "MIGRATION_SHA256_MISMATCH", detail: `${mig.name}: file sha256 ${f.sha256} != manifest ${mig.sha256}` });
    const exceptions = mig.exceptions ?? [];
    const guard = exceptions.find((x) => x.kind === "PLPGSQL_TRIGGER_GUARD");
    if (guard) {
      const scan = scanTriggerGuardFile(f.sql);
      if (!scan.ok) {
        for (const v of scan.violations) failures.push({ code: "NOT_ADDITIVE_ONLY", detail: `${mig.name}: ${v.reason} :: ${v.statement}` });
        continue;
      }
      const knownFunctions = new Set([...scan.creates.functions, ...guard.requiresFunctions]);
      const unknown = scan.callees.filter((c) => !knownFunctions.has(c));
      if (unknown.length) failures.push({ code: "GUARD_FUNCTION_UNDECLARED", detail: `${mig.name}: trigger function(s) ${unknown.join(", ")} are neither created in the file nor declared in requiresFunctions` });
      if (canonicalCreates({ functions: scan.creates.functions, triggers: scan.creates.triggers }) !== canonicalCreates(mig.creates)) {
        failures.push({ code: "MANIFEST_OBJECTS_MISMATCH", detail: `${mig.name}: the functions/triggers the SQL creates differ from the manifest's creates list` });
      }
      continue;
    }
    const scan = scanWithExceptions(f.sql, exceptions);
    if (!scan.ok) {
      for (const v of scan.violations) failures.push({ code: "NOT_ADDITIVE_ONLY", detail: `${mig.name}: ${v.reason} :: ${v.statement}` });
      continue;
    }
    for (const x of exceptions.filter((e) => e.kind === "DROP_CHAIN_INDEX")) {
      if (!created.has(x.index)) {
        failures.push({ code: "DROP_TARGET_NOT_CHAIN_OBJECT", detail: `${mig.name}: DROP_CHAIN_INDEX ${x.index} is not created by an EARLIER migration of this same manifest (a pre-existing production index may never be dropped)` });
      }
    }
    for (const x of exceptions.filter((e) => e.kind === "VALIDATED_CONSTRAINT")) {
      if (!scan.creates.constraints.some((c) => c.table === x.table)) failures.push({ code: "EXCEPTION_TABLE_MISMATCH", detail: `${mig.name}: VALIDATED_CONSTRAINT table ${x.table} has no constraint added by the pinned statement` });
    }
    if (canonicalCreates(scan.creates) !== canonicalCreates(mig.creates)) {
      failures.push({ code: "MANIFEST_OBJECTS_MISMATCH", detail: `${mig.name}: the objects the SQL creates differ from the manifest's creates list` });
    }
  }
  failures.push(...checkDefinitionCompleteness(manifest));
  return failures;
}

/** A schemaVersion 2 manifest must declare a reviewed definition for EVERY object it creates, and nothing else (fail closed). */
export function checkDefinitionCompleteness(manifest) {
  const failures = [];
  if (manifest.schemaVersion !== 2) return failures;
  const idx = new Map(manifest.migrations.map((m, i) => [m.name, i]));
  for (const [ci, mig] of manifest.migrations.entries()) {
    const want = expectedDefinitionKeys(mig);
    const have = Object.keys(mig.definitions ?? {}).sort();
    if (JSON.stringify(want) !== JSON.stringify(have)) {
      failures.push({ code: "MANIFEST_DEFINITIONS_INCOMPLETE", detail: `${mig.name}: declared definitions [${have.length}] do not match the created objects [${want.length}] one-to-one` });
    }
    for (const [k, list] of Object.entries(mig.definitionChanges ?? {})) {
      let last = ci;
      if (!want.includes(k)) failures.push({ code: "MANIFEST_DEFINITIONS_INCOMPLETE", detail: `${mig.name}: definitionChanges names '${k}', which this migration does not create` });
      for (const ch of list) {
        const at = idx.get(ch.after);
        if (at === undefined || at <= last) failures.push({ code: "MANIFEST_DEFINITIONS_INCOMPLETE", detail: `${mig.name}: definitionChanges '${k}' must follow the migrations in order, each after a later migration of this manifest` });
        else last = at;
      }
    }
  }
  return failures;
}

/** Index name -> position of the migration that drops it. */
export function droppedIndexPositions(manifest) {
  const out = new Map();
  for (const [i, m] of manifest.migrations.entries()) for (const x of m.exceptions ?? []) if (x.kind === "DROP_CHAIN_INDEX") out.set(x.index, i);
  return out;
}

/**
 * The reviewed definition of one object as it must stand when the first `phase` migrations of the manifest are applied: the definition recorded
 * right after its creating migration, replaced by the latest later change recorded by a migration that is itself among the applied ones.
 */
export function expectedDefinition(manifest, creatorIndex, key, phase) {
  const mig = manifest.migrations[creatorIndex];
  let want = mig.definitions?.[key];
  const idx = new Map(manifest.migrations.map((m, i) => [m.name, i]));
  for (const ch of mig.definitionChanges?.[key] ?? []) if (idx.get(ch.after) < phase) want = ch.definition;
  return want;
}

/** Index names a later migration of the manifest drops (they exist only transiently inside the chain). */
export function droppedIndexNames(manifest) {
  return new Set(manifest.migrations.flatMap((m) => (m.exceptions ?? []).filter((x) => x.kind === "DROP_CHAIN_INDEX").map((x) => x.index)));
}

// ─── successor batches: predecessor linkage and required pre-existing schema ────────────────────────────────

/**
 * A successor manifest is a SEPARATE reviewed batch that starts exactly where its predecessor ends. Offline proof, no database:
 * the predecessor is a valid manifest of this repository; every migration of the repository that sorts at or before the predecessor's last
 * migration is exactly (the predecessor's anchor chain + the predecessor's batch); the successor's anchor is the ledger the predecessor
 * leaves behind (count and sha256, computed from the committed files: an EXPECTED value, not an observed production ledger); the
 * successor's migrations all sort after the predecessor's last migration. Returns [{code, detail}].
 */
export function checkPredecessorLink(successor, predecessor, local, predecessorSha256) {
  const failures = [];
  const fail = (code, detail) => failures.push({ code, detail });
  if (!predecessor) return [{ code: "PREDECESSOR_MISSING", detail: `predecessor batch ${successor.predecessorBatchId} is not a valid manifest in this repository` }];
  // Fail closed: the binding must be declared, the digest must have been computed from the actual file, and both must agree.
  if (!SHA256_PATTERN.test(successor.predecessorManifestSha256 ?? "")) return [{ code: "PREDECESSOR_BINDING_MISSING", detail: `successor ${successor.batchId} does not bind predecessor ${successor.predecessorBatchId} to a manifest sha256` }];
  if (!SHA256_PATTERN.test(predecessorSha256 ?? "") || successor.predecessorManifestSha256 !== predecessorSha256) {
    return [{ code: "PREDECESSOR_BINDING_MISMATCH", detail: `predecessor manifest ${predecessor.batchId} is not the reviewed file the successor is bound to (bound ${successor.predecessorManifestSha256}, found ${predecessorSha256 ?? "unknown"})` }];
  }
  if (predecessor.batchId !== successor.predecessorBatchId) return [{ code: "PREDECESSOR_IDENTITY_MISMATCH", detail: `the file read for ${successor.predecessorBatchId} declares batchId ${predecessor.batchId}` }];
  const last = predecessor.migrations[predecessor.migrations.length - 1].name;
  const names = [...local.keys()].filter((n) => byteOrder(n, last) <= 0).sort(byteOrder);
  const predNames = predecessor.migrations.map((m) => m.name);
  const tail = names.slice(names.length - predNames.length);
  if (names.length !== predecessor.ledgerAnchor.count + predNames.length || tail.some((n, i) => n !== predNames[i])) {
    fail("PREDECESSOR_CHAIN_MISMATCH", `repository migrations up to ${last} (${names.length}) are not exactly the predecessor anchor (${predecessor.ledgerAnchor.count}) + its ${predNames.length} migrations`);
  }
  const post = ledgerAnchor(names.map((n) => ({ name: n, checksum: local.get(n).sha256 })));
  if (post.count !== successor.ledgerAnchor.count || post.sha256 !== successor.ledgerAnchor.sha256) {
    fail("SUCCESSOR_ANCHOR_NOT_PREDECESSOR_POST_STATE", `successor anchor (count ${successor.ledgerAnchor.count}, sha256 ${successor.ledgerAnchor.sha256}) != the ledger the predecessor leaves behind (count ${post.count}, sha256 ${post.sha256})`);
  }
  for (const m of successor.migrations) if (byteOrder(m.name, last) <= 0) fail("SUCCESSOR_NOT_AFTER_PREDECESSOR", `${m.name} does not sort after the predecessor's last migration ${last}`);
  return failures;
}

/**
 * Every manifest file in the manifest directory declares exactly the batchId its file name carries, and no two files declare the same
 * batchId. An ambiguous or renamed identity could make a predecessor name resolve to a different reviewed file.
 */
export function checkManifestIdentities(repoRoot) {
  const dir = join(repoRoot, MANIFEST_DIR);
  const failures = [];
  if (!existsSync(dir)) return failures;
  const declared = new Map();
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    let id;
    try { id = JSON.parse(readFileSync(join(dir, f), "utf8"))?.batchId; } catch { failures.push({ code: "MANIFEST_IDENTITY_AMBIGUOUS", detail: `${f} is not valid JSON` }); continue; }
    if (typeof id !== "string" || `${id}.json` !== f) failures.push({ code: "MANIFEST_IDENTITY_AMBIGUOUS", detail: `${f} declares batchId ${JSON.stringify(id)}, which is not its file name` });
    if (typeof id === "string") declared.set(id, [...(declared.get(id) ?? []), f]);
  }
  for (const [id, files] of declared) if (files.length > 1) failures.push({ code: "MANIFEST_IDENTITY_AMBIGUOUS", detail: `batchId ${id} is declared by ${files.join(", ")}` });
  return failures;
}

/**
 * Walk the whole predecessor chain of a manifest: no self reference, no cycle, no missing link, no unbound or substituted link, and a bounded length.
 * Each hop is bound to the predecessor file's exact sha256 (see checkPredecessorLink); the ledger-anchor relationship of the FIRST hop is checked by
 * checkPredecessorLink against the committed migration folders. Returns failures ([] = acceptable).
 */
export function checkPredecessorChain(repoRoot, manifest) {
  const failures = [];
  const seen = [manifest.batchId];
  let cur = manifest;
  while (cur.predecessorBatchId) {
    if (seen.includes(cur.predecessorBatchId)) return [...failures, { code: "PREDECESSOR_CYCLE", detail: `predecessor chain revisits ${cur.predecessorBatchId}: ${[...seen, cur.predecessorBatchId].join(" -> ")}` }];
    if (seen.length > MAX_PREDECESSOR_CHAIN) return [...failures, { code: "PREDECESSOR_CHAIN_TOO_LONG", detail: `predecessor chain exceeds ${MAX_PREDECESSOR_CHAIN} links` }];
    const pm = readManifest(repoRoot, cur.predecessorBatchId);
    if (!pm.ok) return [...failures, { code: "PREDECESSOR_MISSING", detail: `predecessor batch ${cur.predecessorBatchId} is not a valid manifest in this repository` }];
    if (cur.predecessorManifestSha256 !== pm.sha256) failures.push({ code: "PREDECESSOR_BINDING_MISMATCH", detail: `${cur.batchId} is bound to ${cur.predecessorManifestSha256 ?? "nothing"} but ${cur.predecessorBatchId} is ${pm.sha256}` });
    seen.push(cur.predecessorBatchId);
    cur = pm.manifest;
  }
  return failures;
}

/**
 * Read-only: every pre-existing object the manifest declares as REQUIRED (for example the unique keys a new foreign key references) must exist
 * with exactly its reviewed definition. Evaluated before any mutation; a missing or altered object blocks the batch.
 */
export async function findRequiredExistingMismatches(client, manifest) {
  const bad = [];
  for (const r of manifest.requiredExisting ?? []) {
    const have = await readObjectDefinition(client, r.kind, r.object, { canonicalColumnOrder: true });
    const label = `${r.kind} ${typeof r.object === "string" ? r.object : JSON.stringify(r.object)}`;
    if (have === null) bad.push(`required existing ${label} is missing`);
    else if (have !== r.definition) bad.push(`required existing ${label} differs from its reviewed definition`);
  }
  return bad;
}

// ─── ledger classification (pure) ────────────────────────────────────────────

/**
 * Classify the live ledger against the manifest and main's migration folders.
 *
 * rows: [{ name, checksum, finished_at, rolled_back_at }] (every _prisma_migrations row).
 * local: Map name -> { sha256 } for every committed migration folder.
 *
 * An UNFINISHED row (finished_at null, not rolled back: Prisma's P3009 "failed migration") ALWAYS blocks. A ROLLED-BACK
 * row (an operator ran `prisma migrate resolve --rolled-back` on a failed attempt) is tolerated ONLY for a member of
 * this batch (it is the normal history of a failed attempt that was resolved and later re-applied), so an
 * interrupted batch can be resumed after a failed member was explicitly resolved; a rolled-back row for any other
 * migration blocks. Prisma does NOT wrap a migration in a transaction (measured: db.test case B), so a failed
 * attempt can leave the schema effects of its earlier statements behind; findPreexistingObjects refuses to
 * proceed while any object a pending migration will create already exists, so such leftovers must be removed
 * (manifest rollbackSql) before the batch can resume.
 *
 * Verdicts (ok only for FRESH_OK and RESUME_OK):
 *   FAILED_LEDGER_ROW      an unfinished row (P3009) exists -> resolve it out of band before any batch
 *   ROLLED_BACK_ROW_NOT_RESUMABLE  a rolled-back row for a migration that is not a member of this batch
 *   DUPLICATE_LEDGER_ROW   the same migration recorded twice
 *   LEDGER_NOT_IN_MAIN     an applied migration whose folder is not in main
 *   PENDING_SET_MISMATCH   the pending set (main folders absent from the ledger) is not exactly the manifest
 *                          (or a SUFFIX of it, for resume), in order -- includes extra pending migrations
 *   APPLIED_PREFIX_INVALID a manifest migration is applied out of order, or its recorded checksum differs
 *   ANCHOR_MISMATCH        the non-batch ledger rows do not equal the manifest's count + hash
 *   NOTHING_TO_APPLY       every batch migration is already applied
 */
export function classifyBatchLedger({ manifest, rows, local }) {
  const fail = (verdict, detail) => ({ ok: false, verdict, detail });
  const names = manifest.migrations.map((m) => m.name);
  const nameSet = new Set(names);

  const seen = new Set();
  const rolledBack = [];
  for (const r of rows) {
    if (!r.finished_at && !r.rolled_back_at) {
      return fail("FAILED_LEDGER_ROW", `ledger row ${r.name} is unfinished (finished_at is null, P3009); resolve it out of band before any batch (docs/opsiq/ci/PRODUCTION_BATCH_MIGRATION_RUNBOOK.md)`);
    }
    if (r.rolled_back_at) {
      rolledBack.push(r);
      continue;
    }
    if (seen.has(r.name)) return fail("DUPLICATE_LEDGER_ROW", `ledger records ${r.name} more than once`);
    seen.add(r.name);
  }
  for (const r of rolledBack) {
    if (!nameSet.has(r.name)) {
      return fail("ROLLED_BACK_ROW_NOT_RESUMABLE", `ledger row ${r.name} is rolled back and is not a member of this batch`);
    }
  }
  const applied = rows.filter((r) => r.finished_at && !r.rolled_back_at);
  for (const r of applied) {
    if (!local.has(r.name)) return fail("LEDGER_NOT_IN_MAIN", `applied migration ${r.name} has no folder in the checked-out main`);
  }

  const pending = [...local.keys()].filter((n) => !seen.has(n)).sort(byteOrder);
  const k = names.filter((n) => seen.has(n)).length;
  if (k === names.length) return fail("NOTHING_TO_APPLY", "every migration of the batch is already applied");
  // Applied batch members must be exactly the leading k names (a prefix), never a gap.
  for (let i = 0; i < names.length; i++) {
    if ((i < k) !== seen.has(names[i])) return fail("APPLIED_PREFIX_INVALID", `batch migration ${names[i]} is ${seen.has(names[i]) ? "applied" : "not applied"} out of order: applied members must be a leading prefix`);
  }
  const expectedPending = names.slice(k);
  if (pending.length !== expectedPending.length || pending.some((p, i) => p !== expectedPending[i])) {
    return fail("PENDING_SET_MISMATCH", `pending set [${pending.join(", ")}] is not exactly the ${k === 0 ? "manifest" : "unapplied suffix of the manifest"} [${expectedPending.join(", ")}]`);
  }
  const byName = new Map(applied.map((r) => [r.name, r]));
  for (const mig of manifest.migrations.slice(0, k)) {
    const row = byName.get(mig.name);
    if (row.checksum !== mig.sha256) return fail("APPLIED_PREFIX_INVALID", `applied ${mig.name} has recorded checksum ${row.checksum} != manifest ${mig.sha256}`);
  }
  const anchor = ledgerAnchor(applied.filter((r) => !nameSet.has(r.name)));
  if (anchor.count !== manifest.ledgerAnchor.count || anchor.sha256 !== manifest.ledgerAnchor.sha256) {
    return fail("ANCHOR_MISMATCH", `pre-batch ledger (count ${anchor.count}, sha256 ${anchor.sha256}) != manifest anchor (count ${manifest.ledgerAnchor.count}, sha256 ${manifest.ledgerAnchor.sha256})`);
  }
  return {
    ok: true,
    verdict: k === 0 ? "FRESH_OK" : "RESUME_OK",
    mode: k === 0 ? "FRESH" : "RESUME",
    appliedPrefix: names.slice(0, k),
    pending: expectedPending,
    rolledBackAttempts: rolledBack.map((r) => r.name),
    anchor,
  };
}

/** Post-deploy ledger check: the ledger is exactly pre-batch anchor + the whole batch, all finished, checksums equal. */
export function classifyPostBatchLedger({ manifest, rows }) {
  const names = manifest.migrations.map((m) => m.name);
  const nameSet = new Set(names);
  const failures = [];
  // An operator-resolved rolled-back attempt of a batch member is history, not state: it is excluded from the effective ledger below.
  const effective = rows.filter((r) => !(r.rolled_back_at && nameSet.has(r.name)));
  for (const r of effective) if (!r.finished_at || r.rolled_back_at) failures.push(`ledger row ${r.name} is ${r.rolled_back_at ? "rolled back" : "unfinished"}`);
  const byName = new Map();
  for (const r of effective) {
    // A duplicated row (same name twice) is not flagged here: it is caught by the exact effective-row count below (anchor + batch).
    byName.set(r.name, r);
  }
  for (const mig of manifest.migrations) {
    const r = byName.get(mig.name);
    if (!r) failures.push(`batch migration ${mig.name} is missing from the ledger`);
    else if (r.checksum !== mig.sha256) failures.push(`batch migration ${mig.name} recorded checksum ${r.checksum} != manifest ${mig.sha256}`);
  }
  const anchor = ledgerAnchor(effective.filter((r) => !nameSet.has(r.name)));
  if (anchor.count !== manifest.ledgerAnchor.count || anchor.sha256 !== manifest.ledgerAnchor.sha256) {
    failures.push(`non-batch ledger (count ${anchor.count}, sha256 ${anchor.sha256}) != pre-batch anchor (count ${manifest.ledgerAnchor.count}, sha256 ${manifest.ledgerAnchor.sha256})`);
  }
  if (effective.length !== manifest.ledgerAnchor.count + names.length) failures.push(`ledger has ${effective.length} effective rows, expected ${manifest.ledgerAnchor.count + names.length}`);
  return { ok: failures.length === 0, failures };
}

/**
 * Cross-check prisma's own `migrate status` text: when migrations are pending it exits non-zero and lists exactly the
 * unapplied names. The listed set must equal the expected pending set (an independent view of the same fact).
 */
export function crossCheckPrismaStatus({ exitCode, output, expectedPending }) {
  const text = typeof output === "string" ? output : "";
  for (const marker of ["P1000", "P1001", "P1002", "P1010", "Can't reach database", "Authentication failed"]) {
    if (text.includes(marker)) return { ok: false, reason: `connection-error marker '${marker}' in migrate status output` };
  }
  for (const marker of ["P3009", "failed migration", "have failed"]) {
    if (text.includes(marker)) return { ok: false, reason: `failed-migration marker '${marker}' in migrate status output` };
  }
  if (exitCode === 0) return { ok: false, reason: "migrate status reports no pending migration but the manifest expects some" };
  const marker = "have not yet been applied";
  const at = text.indexOf(marker);
  if (at < 0) return { ok: false, reason: "migrate status output did not match the expected pending signature" };
  const names = Array.from(new Set(text.slice(at).match(/[0-9]{14}_[a-zA-Z0-9_]+/g) ?? [])).sort(byteOrder);
  const want = [...expectedPending].sort(byteOrder);
  if (names.length !== want.length || names.some((n, i) => n !== want[i])) {
    return { ok: false, reason: `prisma lists pending [${names.join(", ")}] != expected [${want.join(", ")}]` };
  }
  return { ok: true, reason: `prisma pending list equals the expected ${want.length} migration(s)` };
}

// ─── database reads (fixed, parameterized, READ ONLY) ────────────────────────

export const LEDGER_SQL =
  'SELECT migration_name AS name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name COLLATE "C"';

export async function assertReadOnlySession(client) {
  const r = await client.query("SHOW default_transaction_read_only");
  if (r.rows[0]?.default_transaction_read_only !== "on") {
    throw Object.assign(new Error('session is not read-only: set PGOPTIONS="-c default_transaction_read_only=on"'), { gateCode: "SESSION_NOT_READ_ONLY" });
  }
}

export async function readLedger(client) {
  const r = await client.query(LEDGER_SQL);
  return r.rows.map((x) => ({ name: x.name, checksum: x.checksum, finished_at: x.finished_at, rolled_back_at: x.rolled_back_at }));
}

/** Which expected objects exist right now. Every query is fixed text with bound parameters. */
export async function objectExists(client, kind, o) {
  switch (kind) {
    case "tables": {
      const r = await client.query("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1", [o]);
      return { exists: r.rowCount > 0 };
    }
    case "columns": {
      const r = await client.query(
        "SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2",
        [o.table, o.column]
      );
      return { exists: r.rowCount > 0, nullable: r.rows[0] ? r.rows[0].is_nullable === "YES" : undefined };
    }
    case "indexes": {
      const r = await client.query("SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2", [o.table, o.name]);
      return { exists: r.rowCount > 0, unique: r.rows[0] ? /^CREATE UNIQUE INDEX /.test(r.rows[0].indexdef) : undefined };
    }
    case "types": {
      const r = await client.query(
        "SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typname = $1",
        [o]
      );
      return { exists: r.rowCount > 0 };
    }
    case "constraints": {
      const r = await client.query(
        "SELECT c.convalidated FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = 'public' AND t.relname = $1 AND c.conname = $2",
        [o.table, o.name]
      );
      return { exists: r.rowCount > 0, validated: r.rows[0] ? r.rows[0].convalidated === true : undefined };
    }
    case "functions": {
      const r = await client.query("SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = $1", [o]);
      return { exists: r.rowCount > 0 };
    }
    case "triggers": {
      const r = await client.query(
        "SELECT 1 FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE NOT g.tgisinternal AND n.nspname = 'public' AND t.relname = $1 AND g.tgname = $2",
        [o.table, o.name]
      );
      return { exists: r.rowCount > 0 };
    }
    default:
      throw new Error(`unknown object kind ${kind}`);
  }
}

/** Canonical key of one created object inside a migration's `definitions` map. */
export function definitionKey(kind, o) {
  switch (kind) {
    case "tables": return `table:${o}`;
    case "columns": return `column:${o.table}.${o.column}`;
    case "indexes": return `index:${o.name}`;
    case "types": return `type:${o}`;
    case "constraints": return `constraint:${o.table}.${o.name}`;
    case "functions": return `function:${o}`;
    case "triggers": return `trigger:${o.table}.${o.name}`;
    default: throw new Error(`unknown object kind ${kind}`);
  }
}

/** Every definition key a migration must declare: one per created object, including a chain index a later migration drops (it must match until then). */
export function expectedDefinitionKeys(mig) {
  const keys = [];
  for (const kind of ["tables", "columns", "indexes", "types", "constraints", "functions", "triggers"]) {
    for (const o of mig.creates[kind] ?? []) {
      keys.push(definitionKey(kind, o));
    }
  }
  return keys.sort();
}

const COLUMN_DEF_SQL =
  "SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull, pg_get_expr(d.adbin, d.adrelid) AS dflt " +
  "FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum " +
  "WHERE n.nspname = 'public' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped AND ($2::text IS NULL OR a.attname = $2) ORDER BY a.attnum";

/**
 * The ACTUAL catalog definition of one object, as a canonical string (fixed queries, bound parameters, read-only):
 *   column      type | NOT NULL/NULL | default expression
 *   table       the ordered "name type notnull default" of every column
 *   index       pg_get_indexdef  (columns, uniqueness, method, predicate)
 *   constraint  pg_get_constraintdef + validated flag
 *   trigger     pg_get_triggerdef (timing, events, level, function)
 *   function    sha256 of the body text + security-definer flag + proconfig (search_path) + return type + language
 *   type        the ordered enum labels
 * Returns null when the object does not exist.
 */
export async function readObjectDefinition(client, kind, o, opts = {}) {
  switch (kind) {
    case "columns": {
      const r = await client.query(COLUMN_DEF_SQL, [o.table, o.column]);
      return r.rowCount === 1 ? `${r.rows[0].type}|${r.rows[0].notnull ? "NOT NULL" : "NULL"}|${r.rows[0].dflt ?? ""}` : null;
    }
    case "tables": {
      const r = await client.query(COLUMN_DEF_SQL, [o, null]);
      // Default (every historical, immutable manifest): physical column order, exactly as reviewed. A REQUIRED-existing declaration sets
      // canonicalColumnOrder: physical order has no semantic meaning for a pre-existing table, so the definition is ordered by column NAME (byte order).
      const cols = r.rows.map((x) => `${x.name} ${x.type} ${x.notnull ? "NOT NULL" : "NULL"} ${x.dflt ?? ""}`.trim());
      return r.rowCount > 0 ? (opts.canonicalColumnOrder === true ? cols.sort(byteOrder) : cols).join("; ") : null;
    }
    case "indexes": {
      const r = await client.query(
        "SELECT i.indexdef, x.indisvalid AS valid, x.indisready AS ready, x.indislive AS live FROM pg_indexes i JOIN pg_namespace n ON n.nspname = i.schemaname JOIN pg_class c ON c.relname = i.indexname AND c.relnamespace = n.oid JOIN pg_index x ON x.indexrelid = c.oid WHERE i.schemaname = 'public' AND i.tablename = $1 AND i.indexname = $2",
        [o.table, o.name]
      );
      return r.rowCount === 1 ? `${r.rows[0].indexdef}|valid:${r.rows[0].valid}|ready:${r.rows[0].ready}|live:${r.rows[0].live}` : null;
    }
    case "constraints": {
      const r = await client.query(
        "SELECT pg_get_constraintdef(c.oid) AS d, c.convalidated AS v FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = 'public' AND t.relname = $1 AND c.conname = $2",
        [o.table, o.name]
      );
      return r.rowCount === 1 ? `${r.rows[0].d}${r.rows[0].v ? "" : " [NOT VALIDATED]"}` : null;
    }
    case "triggers": {
      const r = await client.query(
        "SELECT pg_get_triggerdef(g.oid) AS d, g.tgenabled AS en FROM pg_trigger g JOIN pg_class t ON t.oid = g.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE NOT g.tgisinternal AND n.nspname = 'public' AND t.relname = $1 AND g.tgname = $2",
        [o.table, o.name]
      );
      return r.rowCount === 1 ? `${r.rows[0].d}|enabled:${r.rows[0].en}` : null;
    }
    case "functions": {
      const r = await client.query(
        "SELECT p.prosrc AS src, p.prosecdef AS sd, p.proconfig AS cfg, format_type(p.prorettype, NULL) AS ret, l.lanname AS lang FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang WHERE n.nspname = 'public' AND p.proname = $1",
        [o]
      );
      return r.rowCount === 1 ? `sha256:${sha256Hex(r.rows[0].src)}|secdef:${r.rows[0].sd}|config:${(r.rows[0].cfg ?? []).join(",")}|returns:${r.rows[0].ret}|lang:${r.rows[0].lang}` : null;
    }
    case "types": {
      const r = await client.query("SELECT e.enumlabel AS l FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typname = $1 ORDER BY e.enumsortorder", [o]);
      return r.rowCount > 0 ? r.rows.map((x) => x.l).join(",") : null;
    }
    default:
      throw new Error(`unknown object kind ${kind}`);
  }
}

const KINDS = ["tables", "columns", "indexes", "types", "constraints", "functions", "triggers"];

/** Pre-mutation: none of the objects a pending migration will create may already exist (a ghost object would fail it mid-batch). */
export async function findPreexistingObjects(client, migrations) {
  const found = [];
  for (const mig of migrations) {
    for (const kind of KINDS) {
      for (const o of mig.creates[kind] ?? []) {
        if ((await objectExists(client, kind, o)).exists) found.push(`${mig.name}: ${kind} ${typeof o === "string" ? o : JSON.stringify(o)} already exists`);
      }
    }
  }
  return found;
}

/**
 * Every expected object of the first `phase` migrations of the batch exists with its reviewed definition AND its protection in effect
 * (index valid/ready/live, trigger enabled, constraint validated; all part of the canonical definition). Used twice with the same code:
 * post-mutation with phase = the whole batch, and before any further mutation with phase = the migrations already applied (a resumed run).
 * Phase-aware: an index created and later dropped by the chain must EXIST with its definition until the dropping migration is applied and
 * must be ABSENT afterwards; any other object whose definition legitimately evolves later is compared with the definition valid at that phase.
 */
export async function findMissingObjects(client, migrations, manifest = { migrations }, phase = manifest.migrations.length) {
  const missing = [];
  const dropPos = droppedIndexPositions(manifest);
  const validatedTables = new Set();
  for (const mig of migrations) for (const x of mig.exceptions ?? []) if (x.kind === "VALIDATED_CONSTRAINT") validatedTables.add(x.table);
  for (const [mi, mig] of manifest.migrations.slice(0, phase).entries()) {
    for (const kind of KINDS) {
      for (const o of mig.creates[kind] ?? []) {
        const gone = kind === "indexes" && dropPos.has(o.name) && dropPos.get(o.name) < phase;
        const r = await objectExists(client, kind, o);
        const label = `${mig.name}: ${kind} ${typeof o === "string" ? o : JSON.stringify(o)}`;
        if (gone) {
          if (r.exists) missing.push(`${label} should have been dropped by the chain but still exists`);
          continue;
        }
        if (!r.exists) missing.push(`${label} is missing`);
        else if (kind === "columns" && o.nullable !== undefined && r.nullable !== o.nullable) missing.push(`${label} nullability differs`);
        else if (kind === "indexes" && o.unique !== undefined && r.unique !== Boolean(o.unique)) missing.push(`${label} uniqueness differs`);
        else if (kind === "constraints" && validatedTables.has(o.table) && r.validated === false) missing.push(`${label} is not validated`);
        else if (mig.definitions) {
          const want = expectedDefinition(manifest, mi, definitionKey(kind, o), phase);
          const have = await readObjectDefinition(client, kind, o);
          if (want === undefined) missing.push(`${label} has no declared definition`);
          else if (have !== want) missing.push(`${label} definition or protection state differs from the reviewed definition`);
        }
      }
    }
  }
  return missing;
}

/**
 * Read-only exception preconditions, evaluated BEFORE any mutation against the live database (fail closed):
 *   VALIDATED_CONSTRAINT  the table either does not exist yet and is created by an EARLIER pending migration of this manifest, or exists with at most
 *                         maxRows rows (exact count, read-only). A constraint validated under lock is only accepted on a provably small/empty table.
 *   PLPGSQL_TRIGGER_GUARD every function the file's triggers call but does not create (requiresFunctions) already exists.
 * The row count uses a fixed query with a bound table name (format %I), never text built from the manifest.
 */
export async function checkExceptionPreconditions(client, pendingMigs) {
  const problems = [];
  const createdByEarlierPending = new Set();
  for (const mig of pendingMigs) {
    for (const x of mig.exceptions ?? []) {
      if (x.kind === "VALIDATED_CONSTRAINT") {
        const t = await objectExists(client, "tables", x.table);
        if (!t.exists) {
          if (!createdByEarlierPending.has(x.table)) problems.push(`${mig.name}: VALIDATED_CONSTRAINT table ${x.table} does not exist and is not created by an earlier pending migration`);
        } else {
          const r = await client.query(
            "SELECT (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', 'public', $1::text), false, true, '')))[1]::text::bigint AS n",
            [x.table]
          );
          const n = Number(r.rows[0].n);
          if (n > x.maxRows) problems.push(`${mig.name}: table ${x.table} has ${n} rows, above the reviewed ceiling ${x.maxRows} for validating a constraint under lock`);
        }
      }
      if (x.kind === "PLPGSQL_TRIGGER_GUARD") {
        for (const fn of x.requiresFunctions) {
          const have = await readObjectDefinition(client, "functions", fn);
          if (have === null) problems.push(`${mig.name}: required function ${fn} does not exist`);
          else if (have !== x.requiredFunctionDefinitions?.[fn]) problems.push(`${mig.name}: required function ${fn} differs from the reviewed definition (body, security-definer flag, search_path, return type or language)`);
        }
      }
    }
    for (const t of mig.creates.tables ?? []) createdByEarlierPending.add(t);
  }
  return problems;
}

/**
 * READ-ONLY, INFORMATIONAL, NEVER GATING: the cost/lock context an operator needs to judge the dispatch window. Estimated row counts
 * (pg_class.reltuples, -1 = never analyzed) of the tables the pending migrations touch, and how many transactions visible to this role have been
 * open for more than 60 s (pg_stat_activity: a count only; no query text, no user, no client address). A failure of either read yields null,
 * never an error. Sessions of other roles are invisible to a role without pg_read_all_stats, so the count is a lower bound.
 */
export async function readActivitySnapshot(client, tables) {
  const out = { estimatedRows: null, longOpenTransactions: null, note: "informational only; never gates the batch" };
  try {
    const r = await client.query(
      "SELECT c.relname AS t, c.reltuples::bigint::text AS est FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1::text[]) ORDER BY c.relname",
      [tables]
    );
    out.estimatedRows = Object.fromEntries(r.rows.map((x) => [x.t, Number(x.est)]));
  } catch {
    /* informational */
  }
  try {
    const r = await client.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND xact_start IS NOT NULL AND now() - xact_start > interval '60 seconds' AND pid <> pg_backend_pid()"
    );
    out.longOpenTransactions = r.rows[0].n;
  } catch {
    /* informational */
  }
  return out;
}

/** Distinct tables the given migrations create or alter. */
export function touchedTables(migrations) {
  const t = new Set();
  for (const m of migrations) {
    for (const x of m.creates.tables ?? []) t.add(x);
    for (const k of ["columns", "indexes", "constraints"]) for (const x of m.creates[k] ?? []) t.add(x.table);
  }
  return [...t].sort();
}

export async function readRecoveryPoint(client, ledger, tables = []) {
  const r = await client.query(
    "SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS utc, pg_current_wal_lsn()::text AS lsn, current_database() AS db"
  );
  const row = r.rows[0];
  return { capturedAtUtc: row.utc, walLsn: row.lsn, database: row.db, ledgerAnchor: ledgerAnchor(ledger), activity: await readActivitySnapshot(client, tables) };
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

async function withReadOnlyClient(url, fn) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await assertReadOnlySession(client);
    await client.query("BEGIN READ ONLY");
    try {
      return await fn(client);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  } finally {
    await client.end().catch(() => {});
  }
}

function die(code, detail) {
  console.error(`::error::BATCH_GATE=FAIL ${code}: ${detail}`);
  console.log(`BATCH_GATE=FAIL`);
  console.log(`BATCH_GATE_CODE=${code}`);
  process.exit(1);
}

function writeOut(outDir, file, data) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, file), JSON.stringify(data, null, 2) + "\n");
}

async function main() {
  const cmd = process.argv[2];
  const repoRoot = process.cwd();
  const batchId = process.env.BATCH_ID ?? "";
  const outDir = process.env.OUTPUT_DIR || ".";
  const url = process.env.DATABASE_URL ?? "";

  const mf = readManifest(repoRoot, batchId);
  if (!mf.ok) die("MANIFEST_INVALID", mf.errors.join("; "));
  const manifest = mf.manifest;
  const local = readLocalMigrations(repoRoot);
  const fileFailures = checkBatchFiles(manifest, local);
  if (fileFailures.length) die(fileFailures[0].code, fileFailures.map((f) => f.detail).join("; "));
  if (manifest.predecessorBatchId) {
    const ids = checkManifestIdentities(repoRoot);
    if (ids.length) die(ids[0].code, ids.map((f) => f.detail).join("; "));
    const chain = checkPredecessorChain(repoRoot, manifest);
    if (chain.length) die(chain[0].code, chain.map((f) => f.detail).join("; "));
    const pm = readManifest(repoRoot, manifest.predecessorBatchId);
    const link = checkPredecessorLink(manifest, pm.ok ? pm.manifest : null, local, pm.ok ? pm.sha256 : undefined);
    if (link.length) die(link[0].code, link.map((f) => f.detail).join("; "));
  }

  if (cmd === "status-crosscheck") {
    const exitCode = Number(process.env.STATUS_EXIT);
    if (!Number.isInteger(exitCode)) die("STATUS_EXIT_INVALID", "STATUS_EXIT must be an integer");
    const pending = JSON.parse(readFileSync(join(outDir, "batch-preflight.json"), "utf8")).pending;
    const r = crossCheckPrismaStatus({ exitCode, output: process.env.STATUS_OUTPUT ?? "", expectedPending: pending });
    if (!r.ok) die("PRISMA_STATUS_MISMATCH", r.reason);
    console.log(`BATCH_STATUS_CROSSCHECK=PASS ${r.reason}`);
    return;
  }

  if (!url) die("DATABASE_URL_MISSING", "DATABASE_URL is required");

  if (cmd === "preflight") {
    const result = await withReadOnlyClient(url, async (client) => {
      const rows = await readLedger(client);
      const c = classifyBatchLedger({ manifest, rows, local });
      if (!c.ok) return { c };
      const pendingMigs = manifest.migrations.filter((m) => c.pending.includes(m.name));
      const phase = manifest.migrations.filter((m) => c.appliedPrefix.includes(m.name)).length;
      if (phase > 0) {
        const bad = await findMissingObjects(client, manifest.migrations.slice(0, phase), manifest, phase);
        if (bad.length) return { c: { ok: false, verdict: "APPLIED_PREFIX_DEFINITION_MISMATCH", detail: bad.join("; ") } };
      }
      const req = await findRequiredExistingMismatches(client, manifest);
      if (req.length) return { c: { ok: false, verdict: "REQUIRED_EXISTING_SCHEMA_MISMATCH", detail: req.join("; ") } };
      const pre = await findPreexistingObjects(client, pendingMigs);
      if (pre.length) return { c: { ok: false, verdict: "OBJECT_ALREADY_EXISTS", detail: pre.join("; ") } };
      const exc = await checkExceptionPreconditions(client, pendingMigs);
      if (exc.length) return { c: { ok: false, verdict: "EXCEPTION_PRECONDITION_FAILED", detail: exc.join("; ") } };
      return { c, recovery: await readRecoveryPoint(client, rows, touchedTables(pendingMigs)) };
    });
    if (!result.c.ok) die(result.c.verdict, result.c.detail);
    const { c, recovery } = result;
    writeOut(outDir, "batch-preflight.json", { batchId, mode: c.mode, appliedPrefix: c.appliedPrefix, pending: c.pending, rolledBackAttempts: c.rolledBackAttempts, anchor: c.anchor });
    writeOut(outDir, "batch-recovery-point.json", {
      batchId,
      ...recovery,
      note: "Point-in-time-recovery coordinate captured BEFORE any batch mutation. Restore by timestamp or LSN within the provider's history retention window (6 hours on this project). Additive-only scan + per-migration rollbackSql in the manifest are the logical recovery path.",
    });
    console.log(`BATCH_GATE=PASS`);
    console.log(`BATCH_MODE=${c.mode}`);
    console.log(`BATCH_PENDING=${c.pending.length}`);
    console.log(`BATCH_APPLIED_PREFIX=${c.appliedPrefix.length}`);
    console.log(`BATCH_ROLLED_BACK_ATTEMPTS=${c.rolledBackAttempts.length}`);
    console.log(`BATCH_LEDGER_ANCHOR_COUNT=${c.anchor.count}`);
    console.log(`BATCH_RECOVERY_POINT_UTC=${recovery.capturedAtUtc}`);
    console.log(`BATCH_RECOVERY_POINT_LSN=${recovery.walLsn}`);
    console.log(`BATCH_RECOVERY_POINT_DATABASE=${recovery.database}`);
    console.log(`BATCH_ACTIVITY_ESTIMATED_ROWS=${JSON.stringify(recovery.activity.estimatedRows)}`);
    console.log(`BATCH_ACTIVITY_LONG_OPEN_TRANSACTIONS=${recovery.activity.longOpenTransactions}`);
    return;
  }

  if (cmd === "postverify") {
    const result = await withReadOnlyClient(url, async (client) => {
      const rows = await readLedger(client);
      const l = classifyPostBatchLedger({ manifest, rows });
      const missing = await findMissingObjects(client, manifest.migrations, manifest);
      return { l, missing, count: rows.length };
    });
    const problems = [...result.l.failures, ...result.missing];
    if (problems.length) die("POST_BATCH_VERIFICATION_FAILED", problems.join("; "));
    console.log("BATCH_POSTVERIFY=PASS");
    console.log(`BATCH_POSTVERIFY_LEDGER_ROWS=${result.count}`);
    return;
  }

  die("UNKNOWN_SUBCOMMAND", "usage: migration-batch.mjs preflight|status-crosscheck|postverify");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => die(e?.gateCode ?? "UNEXPECTED_ERROR", String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/gi, "<url>")));
}
