import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Business-binding race class (CI-753-05 family): an owner page that submits against a bound business must never turn an unresolved
 * business (list still loading, none selected) into a SILENT no-op. The submit handler must tell the owner why nothing was saved, using the
 * single shared message.
 *
 * Reachability note (honest limit): on the cashflow / marketing / strategy / recovery / sales / operations / execution pages the Add button
 * is disabled without a business and opening the form binds the live business, so the guard is a defensive path that the UI cannot reach;
 * a behavioural test would need an impossible state. The procurement, inventory and campaigns pages DO reach it (their forms open before the
 * list resolves) and have behavioural held-fetch tests. This structural test keeps every page on the same contract.
 */
const OWNER_DIR = join(process.cwd(), "src/app/(authenticated)/owner");

function pageFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...pageFiles(p));
    else if (name === "page.tsx") out.push(p);
  }
  return out;
}

const files = pageFiles(OWNER_DIR);
const submitters = files.filter((f) => /useBusinessBinding/.test(readFileSync(f, "utf8")));

describe("owner pages: an unresolved business is explained, never a silent no-op", () => {
  it("finds the business-bound submitting pages (guards against the scan matching nothing)", () => {
    expect(submitters.length).toBe(10);
  });

  for (const f of submitters) {
    const rel = f.slice(process.cwd().length + 1);
    it(`${rel}: unresolved-business guards use the shared message and do not bare-return`, () => {
      const src = readFileSync(f, "utf8");
      expect(src, "imports the shared message").toContain('from "@/lib/business-scope/unresolved-business-message"');
      expect(src).toContain("UNRESOLVED_BUSINESS_MESSAGE");
      // No bare silent guard on the resolved target: `if (!targetBusinessId) return;` / `if (!(bound ?? selected)) return;`
      expect(src).not.toMatch(/if \(!targetBusinessId\) return;/);
      expect(src).not.toMatch(/if \(!\(snapshotBinding\.boundBusinessId \?\? selected\)\) return;/);
    });
  }
});
