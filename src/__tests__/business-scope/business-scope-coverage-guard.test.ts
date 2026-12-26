/**
 * Architectural guard (A-06): every App Router page that consumes the active-business selection must be protected
 * by the shared business-scope mechanism, or be listed here with a documented reason and an owner of the gap.
 * This catches a NEWLY introduced unprotected consumer. It is a structural net only; behavioural proof for each
 * surface is in the A-06 coverage matrix (docs/opsiq/status/A06_BUSINESS_CONTEXT_COVERAGE.md) and the behavioural
 * tests it names.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const APP = join(process.cwd(), "src", "app");
function pages(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) pages(p, out);
    else if (e === "page.tsx") out.push(p);
  }
  return out;
}

/** Consumers that are not wrapped on purpose. Each entry needs a reason; the list must only shrink. */
const GATED = "Own request-generation guard plus a render-time gate: data (or My-work items) for another business is never rendered, even for one frame or after a failed load; failed load shows an error with Try again. Tests: owner-dashboard-pages-business-scope, owner-tasks-my-work-business-scope, the page business-switch race tests.";
const GUARDED = "Own request-generation guard and per-business draft/loading behaviour pinned by existing tests; a blanket remount breaks those contracts (verified: 20 existing test failures). Moves to useBusinessScopedData page by page; tracked in the A-06 coverage matrix.";
const DOCUMENTED_EXCEPTIONS: Record<string, string> = {
  "src/app/(authenticated)/owner/sales/page.tsx": GATED,
  "src/app/(authenticated)/owner/operations/page.tsx": GATED,
  "src/app/(authenticated)/owner/finance/page.tsx": GATED,
  "src/app/(authenticated)/owner/execution/page.tsx": GATED,
  "src/app/(authenticated)/owner/tasks/page.tsx": GATED,
  "src/app/(authenticated)/owner/outcomes/page.tsx": "Server page; the client view has its own generation guards and business-switch race/frame tests (owner-outcome-timeline).",
  "src/app/(authenticated)/owner/first-run/page.tsx": "Server page hosting the first-run flow that creates a business and re-anchors the selection mid-flow; a remount would reset the flow. FirstRunFlow gates its context to the active business at render time (first-run-business-scope.test.tsx: another business is never shown, failure offers Try again). Remaining: browser-level journey acceptance (open item).",
};

describe("A-06 coverage guard", () => {
  const consumers = pages(APP).filter((f) => {
    const s = readFileSync(f, "utf8");
    return /useActiveBusiness\(|<BusinessContextSelector/.test(s);
  });

  it("finds the known consumer surface (guards against the scan silently matching nothing)", () => {
    expect(consumers.length).toBeGreaterThanOrEqual(25);
  });

  it("every consuming page uses the shared mechanism or is a documented exception", () => {
    const unprotected = consumers
      .filter((f) => {
        const s = readFileSync(f, "utf8");
        return !/withBusinessScopeReset\(/.test(s) && !/useBusinessScopedData\(/.test(s);
      })
      .map((f) => relative(process.cwd(), f))
      .filter((f) => !(f in DOCUMENTED_EXCEPTIONS));
    expect(unprotected).toEqual([]);
  });

  it("documented exceptions are still real unprotected consumers (the list cannot go stale)", () => {
    for (const f of Object.keys(DOCUMENTED_EXCEPTIONS)) {
      const s = readFileSync(join(process.cwd(), f), "utf8");
      expect(/withBusinessScopeReset\(|useBusinessScopedData\(/.test(s), `${f} is now protected: remove it from the exception list`).toBe(false);
    }
  });

  it("a page never reads the business selection through its own second source (no parallel provider)", () => {
    const offenders = consumers.map((f) => readFileSync(f, "utf8")).filter((s) => /createContext\(/.test(s));
    expect(offenders.length).toBe(0);
  });
});
