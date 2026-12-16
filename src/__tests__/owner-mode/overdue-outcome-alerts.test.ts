import { describe, it, expect } from "vitest";
import { measurementDeadline, overdueDays, type OverdueCandidate } from "@/services/owner-mode/overdue-outcome-alerts.service";

const DAY = 86_400_000;
const done = new Date("2026-12-01T00:00:00Z");
const base: OverdueCandidate = { status: "COMPLETED", completedAt: done, verificationWindowDays: 7, outcomeId: null, extendedUntil: null };

describe("overdue outcome definition (G3)", () => {
  it("deadline is completion + authorised window", () => {
    expect(measurementDeadline(base)!.getTime()).toBe(done.getTime() + 7 * DAY);
  });
  it("a task without an authorised window is a scheduling gap, never overdue", () => {
    expect(measurementDeadline({ ...base, verificationWindowDays: null })).toBeNull();
    expect(overdueDays({ ...base, verificationWindowDays: null }, new Date("2027-06-01"))).toBeNull();
    expect(overdueDays({ ...base, verificationWindowDays: 0 }, new Date("2027-06-01"))).toBeNull();
  });
  it("an open observation window is not overdue", () => {
    expect(overdueDays(base, new Date(done.getTime() + 6 * DAY))).toBeNull();
    expect(overdueDays(base, new Date(done.getTime() + 7 * DAY))).toBeNull();
  });
  it("is overdue once the deadline has passed with no outcome", () => {
    expect(overdueDays(base, new Date(done.getTime() + 9 * DAY))).toBe(2);
  });
  it("a recorded outcome is never overdue", () => {
    expect(overdueDays({ ...base, outcomeId: "o1" }, new Date("2027-06-01"))).toBeNull();
  });
  it("only a COMPLETED action can be overdue (not proposed/in-progress/outcome statuses)", () => {
    for (const status of ["PROPOSED", "IN_PROGRESS", "OUTCOME_RECORDED", "OUTCOME_VERIFIED"]) {
      expect(overdueDays({ ...base, status }, new Date("2027-06-01"))).toBeNull();
    }
  });
  it("a valid extension moves the deadline; an earlier revised date never shortens it", () => {
    const ext = new Date(done.getTime() + 20 * DAY);
    expect(overdueDays({ ...base, extendedUntil: ext }, new Date(done.getTime() + 10 * DAY))).toBeNull();
    expect(overdueDays({ ...base, extendedUntil: ext }, new Date(done.getTime() + 22 * DAY))).toBe(2);
    expect(measurementDeadline({ ...base, extendedUntil: new Date(done.getTime() + DAY) })!.getTime()).toBe(done.getTime() + 7 * DAY);
  });
});
