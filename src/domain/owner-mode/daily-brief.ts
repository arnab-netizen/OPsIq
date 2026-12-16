/**
 * Consolidated owner daily briefing (G2): ONE short in-app summary of what needs the owner today, built from
 * signals the platform already computes (priority cards, risk register, pending approvals, blocked work,
 * compliance obligations, overdue outcomes). Pure and deterministic: no I/O, no clock beyond the injected date.
 * Anti-fatigue: an empty briefing is never raised, each section lists at most `MAX_ITEMS_PER_SECTION` items and a
 * count, and the whole message is bounded. Owner-controlled: it informs, it never acts.
 */
export type BriefSectionKey = "critical_conditions" | "pending_decisions" | "blocked_work" | "financial_risks" | "upcoming_obligations" | "overdue_outcomes";
export type BriefSeverity = "low" | "medium" | "high" | "critical";

export interface BriefSectionInput { count: number; items: readonly string[] }
export interface DailyBriefInput {
  criticalConditions: BriefSectionInput;
  pendingDecisions: BriefSectionInput;
  blockedWork: BriefSectionInput;
  financialRisks: BriefSectionInput;
  upcomingObligations: BriefSectionInput;
  overdueOutcomes: BriefSectionInput;
}
export interface BriefSection { key: BriefSectionKey; label: string; count: number; items: string[] }
export interface DailyBrief { isEmpty: boolean; severity: BriefSeverity; sections: BriefSection[]; message: string }

export const MAX_ITEMS_PER_SECTION = 3;
const MAX_MESSAGE_CHARS = 900;
const LABELS: Array<[BriefSectionKey, keyof DailyBriefInput, string]> = [
  ["critical_conditions", "criticalConditions", "Critical conditions"],
  ["pending_decisions", "pendingDecisions", "Decisions waiting for you"],
  ["blocked_work", "blockedWork", "Blocked work"],
  ["financial_risks", "financialRisks", "Financial risks"],
  ["upcoming_obligations", "upcomingObligations", "Upcoming obligations"],
  ["overdue_outcomes", "overdueOutcomes", "Overdue outcomes"],
];

export function buildDailyBrief(input: DailyBriefInput): DailyBrief {
  const sections: BriefSection[] = [];
  for (const [key, field, label] of LABELS) {
    const s = input[field];
    const count = Math.max(0, Math.trunc(s.count));
    if (count === 0) continue;
    sections.push({ key, label, count, items: s.items.slice(0, MAX_ITEMS_PER_SECTION) });
  }
  const has = (k: BriefSectionKey) => sections.some((s) => s.key === k);
  const severity: BriefSeverity = has("critical_conditions") ? "critical"
    : has("pending_decisions") || has("financial_risks") || has("blocked_work") ? "high"
    : "medium";
  if (sections.length === 0) return { isEmpty: true, severity: "low", sections, message: "" };
  const lines = sections.map((s) => {
    const shown = s.items.length > 0 ? `: ${s.items.join("; ")}${s.count > s.items.length ? `; +${s.count - s.items.length} more` : ""}` : "";
    return `${s.label} (${s.count})${shown}`;
  });
  let message = `Your daily briefing — ${lines.join(" · ")}`;
  if (message.length > MAX_MESSAGE_CHARS) message = `${message.slice(0, MAX_MESSAGE_CHARS - 1)}…`;
  return { isEmpty: false, severity, sections, message };
}
