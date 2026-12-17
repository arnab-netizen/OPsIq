/**
 * Finance/budget action identity and creation invariants.
 *
 * Approval-routing absence checks ("no finance/budget action carries this id")
 * are only sound if no caller can mint such an id. This pins the invariant:
 * production code creates OwnerFinanceAction / OwnerBudgetAction rows only in
 * the two audited services, and only with a server-generated randomUUID() id
 * that never derives from request input.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const CREATORS = new Set([
  "services/owner-finance/diagnosis.service.ts",
  "services/owner-budget/action-link.service.ts",
]);
const WRITE = /owner(Finance|Budget)Action\s*\.\s*(create|createMany|createManyAndReturn|upsert)\b/;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (e === "generated" || e === "__tests__" || e === "node_modules") continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e)) out.push(p);
  }
  return out;
}

describe("finance/budget action identity invariants", () => {
  const files = walk(ROOT);

  it("only the audited services create finance/budget actions (including via upsert/createMany)", () => {
    const writers = files
      .filter((f) => WRITE.test(readFileSync(f, "utf8")))
      .map((f) => relative(ROOT, f).split("\\").join("/"))
      .filter((f) => !f.includes("qbo-erasure"));
    expect(new Set(writers)).toEqual(CREATORS);
  });

  it("the erasure service never creates finance/budget actions", () => {
    const src = readFileSync(join(ROOT, "services/privacy-erasure/qbo-erasure.service.ts"), "utf8");
    expect(WRITE.test(src)).toBe(false);
  });

  it("every creation assigns a server-generated randomUUID id, never request-derived", () => {
    for (const rel of CREATORS) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      expect(src).toMatch(/import\s*\{[^}]*randomUUID[^}]*\}\s*from\s*"(node:)?crypto"/);
      const calls = [...src.matchAll(/owner(Finance|Budget)Action\s*\.\s*create\s*\(\s*\{\s*data:\s*\{([\s\S]{0,200})/g)];
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) {
        const head = c[2];
        const idLine = head.match(/\bid\b\s*(?::\s*([^,\n]+))?,/);
        expect(idLine, `${rel}: create must set id first`).not.toBeNull();
        const value = idLine![1];
        if (value) expect(value.trim()).toBe("randomUUID()");
        else expect(src).toMatch(/const id = randomUUID\(\)/);
      }
    }
  });

  it("no route or service passes a caller-supplied action id into a create", () => {
    for (const rel of CREATORS) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      expect(src).not.toMatch(/owner(Finance|Budget)Action\s*\.\s*(create|upsert)[\s\S]{0,60}id:\s*(input|body|req|params|data)\./);
    }
  });
});
