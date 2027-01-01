/**
 * Owner Finance — where a saved period sits relative to today, in owner words (pure).
 *
 * Mirrors `evidencePeriodState` (services/owner-spine/current-diagnosis-cycle.ts), the rule every read already uses: only a
 * period that has ENDED is completed evidence; one that has started but not ended is provisional; one that has not started
 * is not evidence at all and is never used. A future-dated snapshot is accepted and kept (the owner may be planning), but it
 * is labelled as such everywhere it is listed so it is never mistaken for an observed month. A test pins this against
 * `evidencePeriodState` so the two cannot drift.
 */
export type SavedPeriodTiming = "completed" | "provisional" | "future";

/**
 * THE period-completion contract (owner decision, 31 Dec 2026): a reporting period is PROVISIONAL through the whole of its
 * final calendar day and becomes COMPLETED only at the start of the next calendar day.
 *
 * Reporting timezone: UTC. OpsIQ stores period dates as date-only values (midnight UTC) and has no per-business timezone
 * field, so the authoritative reporting day is the UTC calendar day. A per-business timezone needs a schema change and is a
 * separate owner-authorised decision; until then this constant is the single place the contract names it.
 *
 * `periodEnd` is the LAST DAY of the period (inclusive), whatever time-of-day component it carries: the period is completed
 * iff `periodEnd` falls on a UTC calendar day strictly before the day containing `now`.
 * Period completion is NOT data completeness or verification: a completed period can still be partial, unverified or later
 * amended, and those are judged separately (first-read sufficiency, data confidence, supersession).
 */
export const EVIDENCE_REPORTING_TIMEZONE = "UTC" as const;

/** Midnight (UTC) at the start of the reporting day containing `now`. */
export function startOfReportingDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * The cut-off every "completed period" database filter uses: a period is completed iff `periodEnd <= cutoff` and provisional
 * (once started) iff `periodEnd > cutoff`. It is the last millisecond before the reporting day begins, which is exactly
 * `periodEnd < startOfReportingDay(now)` for the millisecond-resolution values Date carries.
 */
export function evidenceCompletionCutoff(now: Date): Date {
  return new Date(startOfReportingDay(now).getTime() - 1);
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/**
 * The calendar month `offset` months from the reporting month containing `now` (0 = this month, -1 = last month), as the inclusive
 * date-only range the period contract uses. Derived ONLY from the UTC calendar, never from the device's timezone, so every
 * device (and the server) agrees on which month "this month" and "last month" are at any instant.
 */
export function reportingMonthRange(now: Date, offset: number): { start: string; end: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + offset;
  const first = new Date(Date.UTC(y, m, 1));
  const last = new Date(Date.UTC(y, m + 1, 0)); // day 0 of the next month = last day of this one
  const fmt = (d: Date) => `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return { start: fmt(first), end: fmt(last) };
}

export function savedPeriodTiming(period: { periodStart?: string | Date | null; periodEnd?: string | Date | null }, now: Date): SavedPeriodTiming | null {
  if (!period.periodEnd) return null;
  const end = new Date(period.periodEnd).getTime();
  if (Number.isNaN(end)) return null;
  if (end <= evidenceCompletionCutoff(now).getTime()) return "completed";
  const start = period.periodStart ? new Date(period.periodStart).getTime() : Number.NaN;
  return !Number.isNaN(start) && start <= now.getTime() ? "provisional" : "future";
}

export const SAVED_PERIOD_TIMING_NOTE: Readonly<Record<Exclude<SavedPeriodTiming, "completed">, string>> = Object.freeze({
  provisional: "In progress — treated as provisional until the period ends.",
  future: "Starts in the future — kept on record but not used until the period begins. Check the dates if this was a mistake.",
});
