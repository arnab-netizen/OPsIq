/**
 * Period-completion contract (owner decision 31 Dec 2026): the final calendar day of a reporting period stays PROVISIONAL until the
 * next reporting day (UTC) begins. Every consumer of the shared classification and of the shared database filters must agree.
 * Period completion is a different question from data completeness / verification and is never inferred from it here.
 */
import { describe, it, expect } from "vitest";
import { evidenceCompletionCutoff, startOfReportingDay, savedPeriodTiming, EVIDENCE_REPORTING_TIMEZONE } from "@/domain/owner-finance/period-timing";
import {
  evidencePeriodState, currentEvidenceWhere, provisionalEvidenceWhere, completedSnapshotWhere, provisionalSnapshotWhere,
} from "@/services/owner-spine/current-diagnosis-cycle";
import { currentEffectiveFinancialSnapshotQuery, inProgressFinancialSnapshotQuery } from "@/services/owner-finance/financial-snapshot-selection";
import { quickReportingPeriods } from "@/lib/owner-quick-start";

const d = (s: string) => new Date(s);
const SCOPE = { workspaceId: "w", businessId: "b" };

/** Months whose last day matters: 30/31-day months, February (non-leap and leap), and the year boundary. */
const MONTH_ENDS = ["2026-01-31", "2026-02-28", "2026-04-30", "2026-06-30", "2026-12-31", "2028-02-29"];

/** The database filter's verdict for one instant, as the shared filters express it (applied by hand to the filter objects). */
function dbCompleted(periodEnd: Date, now: Date): boolean {
  return periodEnd.getTime() <= completedSnapshotWhere(now).periodEnd.lte.getTime();
}
function dbProvisional(start: Date, end: Date, now: Date): boolean {
  const w = provisionalSnapshotWhere(now);
  return start.getTime() <= w.periodStart.lte.getTime() && end.getTime() > w.periodEnd.gt.getTime();
}

describe("the reporting day contract", () => {
  it("names UTC as the reporting timezone (no per-business timezone exists; changing it is a separate decision)", () => {
    expect(EVIDENCE_REPORTING_TIMEZONE).toBe("UTC");
  });
  it("startOfReportingDay is 00:00 UTC of the instant's UTC date, independent of the host timezone", () => {
    expect(startOfReportingDay(d("2026-12-31T23:59:59.999Z")).toISOString()).toBe("2026-12-31T00:00:00.000Z");
    expect(startOfReportingDay(d("2027-01-01T00:00:00.000Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
  it("the cut-off is the last millisecond before the reporting day begins", () => {
    expect(evidenceCompletionCutoff(d("2026-12-31T12:00:00Z")).toISOString()).toBe("2026-12-30T23:59:59.999Z");
  });
});

describe.each(MONTH_ENDS)("period ending %s (date-only, stored as 00:00 UTC)", (end) => {
  const periodEnd = d(`${end}T00:00:00.000Z`);
  const periodStart = new Date(Date.UTC(periodEnd.getUTCFullYear(), periodEnd.getUTCMonth(), 1));
  const period = { periodStart, periodEnd };
  const nextDayStart = new Date(periodEnd.getTime() + 86_400_000);
  const instants: Array<[string, Date, "provisional" | "completed"]> = [
    ["the first millisecond of the last day", periodEnd, "provisional"],
    ["noon on the last day", new Date(periodEnd.getTime() + 12 * 3_600_000), "provisional"],
    ["the very last millisecond of the last day", new Date(nextDayStart.getTime() - 1), "provisional"],
    ["the first millisecond of the next day", nextDayStart, "completed"],
    ["a week later", new Date(periodEnd.getTime() + 7 * 86_400_000), "completed"],
    ["the day before the last day", new Date(periodEnd.getTime() - 1), "provisional"],
  ];
  it.each(instants)("%s", (_label, now, expected) => {
    expect(evidencePeriodState(period, now)).toBe(expected);
    expect(savedPeriodTiming(period, now)).toBe(expected); // the domain mirror cannot drift
    expect(dbCompleted(periodEnd, now)).toBe(expected === "completed");
    expect(dbProvisional(periodStart, periodEnd, now)).toBe(expected === "provisional");
    // the cycle filters and the financial-snapshot queries are the same rule
    expect(currentEvidenceWhere(now).snapshot.periodEnd.lte).toEqual(completedSnapshotWhere(now).periodEnd.lte);
    expect(currentEffectiveFinancialSnapshotQuery(SCOPE, undefined, now).where.periodEnd.lte).toEqual(completedSnapshotWhere(now).periodEnd.lte);
    expect(provisionalEvidenceWhere(now).snapshot.periodEnd.gt).toEqual(provisionalSnapshotWhere(now).periodEnd.gt);
    expect(inProgressFinancialSnapshotQuery(SCOPE, undefined, now).where.periodEnd.gt).toEqual(provisionalSnapshotWhere(now).periodEnd.gt);
  });
  it("completed and provisional never overlap and never leave a gap for a started period", () => {
    for (const t of [periodStart.getTime(), periodEnd.getTime() - 1, periodEnd.getTime(), nextDayStart.getTime() - 1, nextDayStart.getTime(), nextDayStart.getTime() + 1]) {
      const now = new Date(t);
      expect(dbCompleted(periodEnd, now) && dbProvisional(periodStart, periodEnd, now)).toBe(false);
      if (t >= periodStart.getTime()) expect(dbCompleted(periodEnd, now) || dbProvisional(periodStart, periodEnd, now)).toBe(true);
    }
  });
});

describe("boundary details", () => {
  it("a period end carrying a time of day is still judged by its calendar day", () => {
    const period = { periodStart: d("2026-12-01T00:00:00Z"), periodEnd: d("2026-12-31T23:59:59.999Z") };
    expect(evidencePeriodState(period, d("2026-12-31T23:59:59.999Z"))).toBe("provisional");
    expect(evidencePeriodState(period, d("2027-01-01T00:00:00.000Z"))).toBe("completed");
    expect(dbCompleted(period.periodEnd, d("2026-12-31T23:59:59.999Z"))).toBe(false);
    expect(dbCompleted(period.periodEnd, d("2027-01-01T00:00:00.000Z"))).toBe(true);
  });
  it("a one-day period (start = end = today) is provisional today and completed tomorrow", () => {
    const day = d("2026-06-15T00:00:00Z");
    expect(evidencePeriodState({ periodStart: day, periodEnd: day }, d("2026-06-15T18:00:00Z"))).toBe("provisional");
    expect(evidencePeriodState({ periodStart: day, periodEnd: day }, d("2026-06-16T00:00:00Z"))).toBe("completed");
  });
  it("a period that has not started is future, never provisional or completed", () => {
    const p = { periodStart: d("2027-01-01T00:00:00Z"), periodEnd: d("2027-01-31T00:00:00Z") };
    expect(evidencePeriodState(p, d("2026-12-31T23:59:59.999Z"))).toBe("future");
    expect(dbCompleted(p.periodEnd, d("2026-12-31T23:59:59.999Z"))).toBe(false);
    expect(dbProvisional(p.periodStart, p.periodEnd, d("2026-12-31T23:59:59.999Z"))).toBe(false);
  });
  it("unparseable or missing ends carry no state", () => {
    expect(evidencePeriodState(null, d("2026-12-31T00:00:00Z"))).toBeNull();
    expect(evidencePeriodState({ periodStart: d("2026-12-01T00:00:00Z"), periodEnd: "not a date" }, d("2026-12-31T00:00:00Z"))).toBeNull();
    expect(savedPeriodTiming({ periodEnd: null }, d("2026-12-31T00:00:00Z"))).toBeNull();
  });
});

describe("quick entry on the final day of a month", () => {
  it.each(["2026-12-31T00:00:00Z", "2026-12-31T12:00:00Z", "2026-12-31T23:59:59Z", "2026-02-28T12:00:00Z", "2028-02-29T12:00:00Z", "2026-06-30T12:00:00Z"])("%s still offers both 'Last month' and 'This month so far'", (iso) => {
    const now = new Date(iso.slice(0, 19)); // device-local calendar parts decide the month; compare by label set
    const ids = quickReportingPeriods(new Date(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12)).map((p) => p.id);
    expect(ids).toEqual(["last_month", "this_month"]);
  });
});
