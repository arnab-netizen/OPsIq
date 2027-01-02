/**
 * The reporting calendar is UTC (interim convention, domain/owner-finance/period-timing.ts). Period selection, date generation and
 * classification must give the SAME answer at the same instant on every device, whatever its timezone. These tests pin real
 * instants under UTC, Asia/Kolkata (+05:30), America/Los_Angeles (-08:00/-07:00) and the extreme offsets Pacific/Kiritimati
 * (+14) and Pacific/Pago_Pago (-11), across month, year and leap-year transitions.
 */
import { describe, it, expect, afterEach } from "vitest";
import { quickReportingPeriods, lastFullCalendarMonth } from "@/lib/owner-quick-start";
import { reportingMonthRange } from "@/domain/owner-finance/period-timing";
import { evidencePeriodState } from "@/services/owner-spine/current-diagnosis-cycle";
import { savedPeriodTiming } from "@/domain/owner-finance/period-timing";

const ORIGINAL_TZ = process.env.TZ;
afterEach(() => { if (ORIGINAL_TZ === undefined) delete process.env.TZ; else process.env.TZ = ORIGINAL_TZ; });

const ZONES = ["UTC", "Asia/Kolkata", "America/Los_Angeles", "Pacific/Kiritimati", "Pacific/Pago_Pago"] as const;

/** Run `fn` with the process timezone switched to `tz`, proving the switch took effect (so a test can never pass vacuously). */
function inZone<T>(tz: string, probe: Date, fn: () => T): T {
  process.env.TZ = tz;
  const offsetMinutes = -probe.getTimezoneOffset();
  const expected: Record<string, (d: Date) => number[]> = {
    UTC: () => [0],
    "Asia/Kolkata": () => [330],
    "America/Los_Angeles": () => [-480, -420],
    "Pacific/Kiritimati": () => [840],
    "Pacific/Pago_Pago": () => [-660],
  };
  expect(expected[tz](probe)).toContain(offsetMinutes);
  return fn();
}

const I = (s: string) => new Date(s);

/** Instant → [last month range, this month range] expected from the UTC calendar, written out explicitly. */
const CASES: Array<[string, string, { start: string; end: string }, { start: string; end: string }]> = [
  ["owner-reported: 31 Dec 20:00Z (Kolkata is already 1 Jan)", "2026-12-31T20:00:00Z", { start: "2026-11-01", end: "2026-11-30" }, { start: "2026-12-01", end: "2026-12-31" }],
  ["owner-reported: 1 Jan 00:30Z (Los Angeles is still 31 Dec)", "2027-01-01T00:30:00Z", { start: "2026-12-01", end: "2026-12-31" }, { start: "2027-01-01", end: "2027-01-31" }],
  ["last ms of a 31-day month", "2026-01-31T23:59:59.999Z", { start: "2025-12-01", end: "2025-12-31" }, { start: "2026-01-01", end: "2026-01-31" }],
  ["first ms of February", "2026-02-01T00:00:00.000Z", { start: "2026-01-01", end: "2026-01-31" }, { start: "2026-02-01", end: "2026-02-28" }],
  ["last ms of a 30-day month", "2026-04-30T23:59:59.999Z", { start: "2026-03-01", end: "2026-03-31" }, { start: "2026-04-01", end: "2026-04-30" }],
  ["last ms of the year", "2027-12-31T23:59:59.999Z", { start: "2027-11-01", end: "2027-11-30" }, { start: "2027-12-01", end: "2027-12-31" }],
  ["first ms of the year", "2028-01-01T00:00:00.000Z", { start: "2027-12-01", end: "2027-12-31" }, { start: "2028-01-01", end: "2028-01-31" }],
  ["leap day noon", "2028-02-29T12:00:00.000Z", { start: "2028-01-01", end: "2028-01-31" }, { start: "2028-02-01", end: "2028-02-29" }],
  ["first ms of March after a leap February", "2028-03-01T00:00:00.000Z", { start: "2028-02-01", end: "2028-02-29" }, { start: "2028-03-01", end: "2028-03-31" }],
  ["non-leap February, last day", "2027-02-28T23:59:59.999Z", { start: "2027-01-01", end: "2027-01-31" }, { start: "2027-02-01", end: "2027-02-28" }],
  ["century non-leap year (2100)", "2100-02-28T12:00:00.000Z", { start: "2100-01-01", end: "2100-01-31" }, { start: "2100-02-01", end: "2100-02-28" }],
];

describe.each(ZONES)("device timezone %s", (tz) => {
  it.each(CASES)("%s", (_label, iso, last, current) => {
    const now = I(iso);
    inZone(tz, now, () => {
      expect(reportingMonthRange(now, -1)).toEqual(last);
      expect(reportingMonthRange(now, 0)).toEqual(current);
      expect(lastFullCalendarMonth(now)).toEqual(last);
      const periods = quickReportingPeriods(now);
      // both options are always available: last month has ended, this month (final day included) is provisional
      expect(periods.map((p) => p.id)).toEqual(["last_month", "this_month"]);
      expect(periods[0]).toMatchObject({ start: last.start, end: last.end, provisional: false });
      expect(periods[1]).toMatchObject({ start: current.start, end: current.end, provisional: true });
    });
  });

  it("every generated period classifies as its label says, at every transition instant", () => {
    for (const [, iso] of CASES) {
      const now = I(iso);
      inZone(tz, now, () => {
        for (const p of quickReportingPeriods(now)) {
          expect(evidencePeriodState({ periodStart: p.start, periodEnd: p.end }, now)).toBe(p.provisional ? "provisional" : "completed");
        }
      });
    }
  });

  it("previously saved periods classify identically on every device (final day provisional, next day completed)", () => {
    const saved = { periodStart: "2026-12-01", periodEnd: "2026-12-31" };
    const table: Array<[string, "provisional" | "completed"]> = [
      ["2026-12-31T00:00:00.000Z", "provisional"], ["2026-12-31T20:00:00.000Z", "provisional"],
      ["2026-12-31T23:59:59.999Z", "provisional"], ["2027-01-01T00:00:00.000Z", "completed"], ["2027-01-01T00:30:00.000Z", "completed"],
    ];
    for (const [iso, want] of table) {
      const now = I(iso);
      inZone(tz, now, () => {
        expect(evidencePeriodState(saved, now)).toBe(want);
        expect(savedPeriodTiming(saved, now)).toBe(want);
      });
    }
  });
});

describe("the reported defects, reproduced against a device-local derivation and closed by the reporting calendar", () => {
  /** The pre-fix derivation (device-local months), kept here only to prove these tests detect it. */
  function deviceLocalLastMonth(now: Date) {
    const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastDay = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
    const ym = `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, "0")}`;
    return { start: `${ym}-01`, end: `${ym}-${String(lastDay).padStart(2, "0")}` };
  }
  it("Kolkata at 2026-12-31T20:00Z: a device-local derivation answers December, the reporting calendar answers November", () => {
    const now = I("2026-12-31T20:00:00Z");
    inZone("Asia/Kolkata", now, () => {
      expect(deviceLocalLastMonth(now)).toEqual({ start: "2026-12-01", end: "2026-12-31" }); // wrong: December has not ended
      expect(lastFullCalendarMonth(now)).toEqual({ start: "2026-11-01", end: "2026-11-30" });
      expect(quickReportingPeriods(now).length).toBe(2);
    });
  });
  it("Los Angeles at 2027-01-01T00:30Z: a device-local derivation answers November, the reporting calendar answers December", () => {
    const now = I("2027-01-01T00:30:00Z");
    inZone("America/Los_Angeles", now, () => {
      expect(deviceLocalLastMonth(now)).toEqual({ start: "2026-11-01", end: "2026-11-30" }); // wrong: December has ended
      expect(lastFullCalendarMonth(now)).toEqual({ start: "2026-12-01", end: "2026-12-31" });
      expect(quickReportingPeriods(now).map((p) => p.id)).toEqual(["last_month", "this_month"]);
    });
  });
});
