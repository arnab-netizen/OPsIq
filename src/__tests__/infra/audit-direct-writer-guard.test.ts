/**
 * Recurrence guard: governed services must write audit rows through emitAuditEvent
 * (workspace hash chain). A direct auditEvent.create/createMany silently breaks
 * verifyAuditChainIntegrity for that workspace.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, sep } from "path";

// Exceptions: the chain writer itself; the test-gated, production-unreachable flood queue (batch of unchained platform rows).
const ALLOWED = new Set(["src/infra/audit.ts", "src/infra/flood-protection-audit-isolation.ts"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) {
      if (["__tests__", "__ignored_tests__", "generated", "node_modules"].includes(n)) continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(n) && !/\.test\./.test(n)) out.push(p);
  }
  return out;
}

describe("audit direct-writer guard", () => {
  it("no production source writes auditEvent rows outside emitAuditEvent", () => {
    const offenders = walk("src")
      .filter((f) => !ALLOWED.has(f.split(sep).join("/")))
      .filter((f) => /auditEvent\s*\.\s*create(Many)?\s*\(/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
