import { describe, it, expect } from "vitest";
import { buildDailyBrief, MAX_ITEMS_PER_SECTION, type DailyBriefInput } from "@/domain/owner-mode/daily-brief";

const none = { count: 0, items: [] as string[] };
const empty: DailyBriefInput = { criticalConditions: none, pendingDecisions: none, blockedWork: none, financialRisks: none, upcomingObligations: none, overdueOutcomes: none };

describe("daily brief builder (G2)", () => {
  it("an empty briefing is never raised (no fatigue)", () => {
    expect(buildDailyBrief(empty)).toMatchObject({ isEmpty: true, message: "", sections: [] });
  });
  it("includes only non-empty sections, in the owner's order", () => {
    const b = buildDailyBrief({ ...empty, overdueOutcomes: { count: 2, items: ["x"] }, pendingDecisions: { count: 1, items: ["1 approval"] } });
    expect(b.sections.map((s) => s.key)).toEqual(["pending_decisions", "overdue_outcomes"]);
    expect(b.isEmpty).toBe(false);
  });
  it("severity: critical conditions → critical; decisions/financial/blocked → high; otherwise medium", () => {
    expect(buildDailyBrief({ ...empty, criticalConditions: { count: 1, items: ["a"] } }).severity).toBe("critical");
    expect(buildDailyBrief({ ...empty, pendingDecisions: { count: 1, items: [] } }).severity).toBe("high");
    expect(buildDailyBrief({ ...empty, financialRisks: { count: 1, items: [] } }).severity).toBe("high");
    expect(buildDailyBrief({ ...empty, blockedWork: { count: 1, items: [] } }).severity).toBe("high");
    expect(buildDailyBrief({ ...empty, upcomingObligations: { count: 1, items: [] } }).severity).toBe("medium");
    expect(buildDailyBrief({ ...empty, overdueOutcomes: { count: 1, items: [] } }).severity).toBe("medium");
  });
  it("caps items per section, reports the remainder, and bounds the message", () => {
    const items = Array.from({ length: 10 }, (_, i) => `risk-${i}-${"x".repeat(200)}`);
    const b = buildDailyBrief({ ...empty, criticalConditions: { count: 10, items }, blockedWork: { count: 10, items }, financialRisks: { count: 10, items } });
    expect(b.sections[0].items).toHaveLength(MAX_ITEMS_PER_SECTION);
    expect(b.message.length).toBeLessThanOrEqual(900);
    const small = buildDailyBrief({ ...empty, criticalConditions: { count: 5, items: ["a", "b", "c", "d", "e"] } });
    expect(small.message).toContain("+2 more");
  });
});
