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
const RAW = /\$(execute|query)Raw[\s\S]{0,400}?(process_execution_tasks|owner_action_outcomes)/;
const PINNED_WRITERS = [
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
    expect(files.filter((f) => RAW.test(readFileSync(f, "utf8"))).map(rel)).toEqual([]);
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
