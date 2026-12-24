/**
 * Operation-specific AI mutation boundary for the entities `aiMutationAttemptFor` may call NONE for
 * (process_execution_task, owner_action_outcome). NONE is accepted only while this boundary holds:
 *  1. the complete set of source files that write those entities is pinned (a new writer fails this test until reviewed);
 *  2. no raw SQL writes those tables outside the pinned writers;
 *  3. the AI layer (src/services/ai/**) cannot reach any pinned writer through its static or dynamic import closure.
 * Scope limit (stays UNKNOWN beyond it): writes by code outside the repository's TypeScript sources (DB console, other
 * services, migrations) are not covered by this static boundary; the audit-chain check in aiMutationAttemptFor covers only
 * audited writes.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync, existsSync } from "fs";
import { join, dirname, resolve } from "path";

const SRC = resolve(__dirname, "../..");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n);
  return statSync(p).isDirectory() ? (p.includes("__tests__") || p.includes("generated") ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) ? [p] : [];
});
const files = walk(SRC);
const rel = (p: string) => p.slice(SRC.length + 1);

const WRITE = /\b(processExecutionTask|ownerActionOutcome)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/;
const PROTECTED_TABLES = "process_execution_tasks|owner_action_outcomes";
const TABLE_FRAGMENT = /process_exec|execution_tasks|owner_action|action_outcomes/i;
const RAW_CALL = /\$(executeRaw|queryRaw)(Unsafe)?/g;

/** Reads a template literal starting at the opening backtick; interpolation sources are inlined so nested SQL stays visible. */
function readTemplate(src: string, start: number): { text: string; end: number } {
  let i = start + 1; let text = "";
  while (i < src.length && src[i] !== "`") {
    if (src[i] === "\\") { text += src[i + 1] ?? ""; i += 2; continue; }
    if (src[i] === "$" && src[i + 1] === "{") {
      let depth = 1; let j = i + 2; let expr = "";
      while (j < src.length && depth > 0) {
        const c = src[j];
        if (c === "`") { const inner = readTemplate(src, j); expr += ` ${inner.text} `; j = inner.end + 1; continue; }
        if (c === "{") depth++; else if (c === "}") { depth--; if (depth === 0) break; }
        expr += c; j++;
      }
      text += ` \u0001${expr}\u0001 `; i = j + 1; continue;
    }
    text += src[i]; i++;
  }
  return { text, end: i };
}

/**
 * Classifies every raw-SQL call in a source file against the protected tables. A statement is a violation when it
 * (a) mutates a protected table (INSERT/UPDATE/DELETE/TRUNCATE/MERGE/ALTER/DROP, including inside a writable CTE; `FOR UPDATE`
 * row locks and mutations of OTHER tables that merely read a protected table are reads), (b) is $executeRaw* on a protected
 * table, (c) interpolates an identifier after a mutation/relation keyword, or (d) is assembled dynamically (Unsafe variants,
 * non-literal arguments, Prisma.raw) in a file that references the protected tables, even by fragment.
 */
export function rawSqlViolations(src: string): string[] {
  const out: string[] = [];
  const target = new RegExp(`\\b(insert\\s+into|delete\\s+from|update(?:\\s+only)?|truncate(?:\\s+table)?|merge\\s+into|alter\\s+table|drop\\s+table)\\s+(?:"?public"?\\.)?"?(${PROTECTED_TABLES})"?\\b`, "i");
  const dynamicTarget = /(?<!\bfor\s)(?<!\bno\s+key\s)\b(insert\s+into|delete\s+from|update|truncate|merge\s+into|alter\s+table|drop\s+table)\s+\u0001/i;
  const mentions = new RegExp(PROTECTED_TABLES, "i");
  const fileMentions = TABLE_FRAGMENT.test(src);
  for (const m of src.matchAll(RAW_CALL)) {
    const isExec = m[1] === "executeRaw"; const unsafe = !!m[2];
    let j = m.index! + m[0].length;
    const skipWs = () => { while (/\s/.test(src[j] ?? "")) j++; };
    skipWs();
    if (src[j] === "<") { let d = 0; do { if (src[j] === "<") d++; else if (src[j] === ">" && src[j - 1] !== "=") d--; j++; } while (d > 0 && j < src.length); skipWs(); }
    if (src[j] !== "`" && src[j] !== "(") continue; // a mention in a comment or type position is not a call
    let text = ""; let literal = true;
    if (src[j] === "`") text = readTemplate(src, j).text;
    else if (src[j] === "(") {
      j++; skipWs();
      if (src.startsWith("Prisma.sql", j)) { j += "Prisma.sql".length; skipWs(); }
      if (src[j] === "`") { const t = readTemplate(src, j); text = t.text; literal = !/^\s*[+.]/.test(src.slice(t.end + 1, t.end + 4)); }
      else literal = false;
    } else literal = false;
    if (target.test(text) || dynamicTarget.test(text)) { out.push(`mutates protected table: ${text.replace(/\s+/g, " ").slice(0, 80)}`); continue; }
    if (isExec && mentions.test(text)) { out.push("$executeRaw on a protected table"); continue; }
    if ((unsafe || !literal || /Prisma\.raw\s*\(/.test(text)) && fileMentions) out.push("dynamically assembled SQL in a file that references protected tables");
  }
  return out;
}
const PINNED_WRITERS = [
  // Reviewed addition: deterministic, owner-triggered derivation of the work-breakdown task for a governed finance/budget action; the closure test below proves the AI layer cannot reach it.
  "services/owner-mode/financial-process-link.service.ts",
  "services/owner-mode/owner-action-outcome.service.ts",
  "services/owner-mode/owner-outcome-verification.service.ts",
  "services/owner-mode/process-execution-bridge.service.ts",
  "services/owner-strategy/startup-execution-blueprint.service.ts",
];

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(SRC, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  for (const c of [base + ".ts", base + ".tsx", join(base, "index.ts")]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}
function closure(roots: string[]): Set<string> {
  const seen = new Set<string>(); const stack = [...roots];
  while (stack.length) {
    const f = stack.pop()!; if (seen.has(f)) continue; seen.add(f);
    for (const m of readFileSync(f, "utf8").matchAll(/(?:from\s+|import\s*\(\s*|require\(\s*)["']([^"']+)["']/g)) {
      const r = resolveImport(f, m[1]); if (r && !seen.has(r)) stack.push(r);
    }
  }
  return seen;
}

describe("AI mutation boundary (process-execution task and outcome entities)", () => {
  it("the set of source files that write the entities is exactly the pinned, reviewed set", () => {
    const writers = files.filter((f) => WRITE.test(readFileSync(f, "utf8"))).map(rel).sort();
    expect(writers).toEqual([...PINNED_WRITERS].sort());
  });

  it("no raw SQL writes those tables", () => {
    expect(files.map((f) => [rel(f), rawSqlViolations(readFileSync(f, "utf8"))] as const).filter(([, v]) => v.length > 0)).toEqual([]);
  });

  it("raw-SQL discrimination: reads pass; every mutation form, writable CTE and dynamic assembly is refused (negative controls)", () => {
    const q = (sql: string) => rawSqlViolations("await db.$queryRaw`" + sql + "`;");
    const x = (sql: string) => rawSqlViolations("await db.$executeRaw`" + sql + "`;");
    // reads are not mutations
    expect(q("SELECT t.id FROM process_execution_tasks t WHERE t.workspace_id = ${w}::uuid")).toEqual([]);
    expect(q("SELECT id FROM process_execution_tasks WHERE x = 1 FOR UPDATE")).toEqual([]);
    expect(q("SELECT id FROM owner_action_outcomes FOR NO KEY UPDATE")).toEqual([]);
    expect(q("UPDATE alerts a SET resolved_at = now() WHERE NOT EXISTS (SELECT 1 FROM process_execution_tasks t WHERE t.id = a.task_id)")).toEqual([]);
    // direct and CTE-hidden mutations
    expect(q("UPDATE process_execution_tasks SET status = 'X'")).not.toEqual([]);
    expect(q("update public.process_execution_tasks set status = 'X'")).not.toEqual([]);
    expect(q('DELETE FROM "owner_action_outcomes" WHERE id = ${i}')).not.toEqual([]);
    expect(q("INSERT INTO owner_action_outcomes (id) VALUES (${i})")).not.toEqual([]);
    expect(q("TRUNCATE TABLE process_execution_tasks")).not.toEqual([]);
    expect(q("MERGE INTO process_execution_tasks t USING s ON t.id = s.id WHEN MATCHED THEN DELETE")).not.toEqual([]);
    expect(q("WITH moved AS (UPDATE process_execution_tasks SET status = 'X' RETURNING id) SELECT id FROM moved")).not.toEqual([]);
    expect(q("WITH ins AS (INSERT INTO owner_action_outcomes (id) VALUES (${i}) RETURNING id) SELECT id FROM ins")).not.toEqual([]);
    expect(x("SELECT 1 FROM process_execution_tasks")).not.toEqual([]);
    // dynamic assembly
    expect(q("UPDATE ${table} SET status = 'X'")).not.toEqual([]);
    expect(q("WITH m AS (DELETE FROM ${Prisma.raw(name)} RETURNING id) SELECT id FROM m")).not.toEqual([]);
    expect(rawSqlViolations("const t = 'process_' + 'execution_tasks'; await db.$queryRawUnsafe('UPDATE ' + t + ' SET a = 1');")).not.toEqual([]);
    expect(rawSqlViolations("const sql = build(); await db.$executeRaw(sql); /* execution_tasks */")).not.toEqual([]);
    expect(rawSqlViolations("await db.$queryRawUnsafe(`SELECT 1 FROM process_execution_tasks`);")).not.toEqual([]);
    // unrelated dynamic SQL in a file that never references the protected tables is outside this boundary
    expect(rawSqlViolations("await db.$queryRawUnsafe('SELECT 1 FROM other_table');")).toEqual([]);
  });

  it("the AI layer cannot reach any pinned writer through its import closure", () => {
    const aiRoots = files.filter((f) => rel(f).startsWith("services/ai/"));
    expect(aiRoots.length).toBeGreaterThan(0);
    const reach = [...closure(aiRoots)].map(rel);
    expect(reach.length).toBeGreaterThan(aiRoots.length); // the traversal really follows imports
    expect(reach.filter((f) => PINNED_WRITERS.includes(f))).toEqual([]);
  });
});

describe("exact runtime identity", () => {
  it("NONE requires the running commit to equal the attested boundary commit; unknown on either side does not match", async () => {
    const { runtimeMatchesBoundaryAttestation: ok } = await import("@/services/owner-mode/process-learning-facts.service");
    expect(ok({ VERCEL_GIT_COMMIT_SHA: "abc", AI_BOUNDARY_ATTESTED_SHA: "abc" } as never)).toBe(true);
    expect(ok({ VERCEL_GIT_COMMIT_SHA: "abc", AI_BOUNDARY_ATTESTED_SHA: "abd" } as never)).toBe(false);
    expect(ok({ VERCEL_GIT_COMMIT_SHA: "abc" } as never)).toBe(false);
    expect(ok({ AI_BOUNDARY_ATTESTED_SHA: "abc" } as never)).toBe(false);
    expect(ok({} as never)).toBe(false);
  });
});
