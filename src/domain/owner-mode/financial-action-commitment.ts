/**
 * Authoritative classification of whether a governed finance/budget action can commit money, derived ONLY from the action's own
 * recorded classification (budget decisionType / finance recommendationCode) — never from an absent exposure or an absent spending limit.
 *
 * An action may be executed with an UNKNOWN exposure by a restricted delegate only when it is explicitly classified NON_COMMITTING
 * (it investigates, collects evidence, blocks, or corrects data — it moves no money). Every other value, including any value this
 * registry does not know, is COMMITTING_OR_UNCLASSIFIED and fails closed: unknown is never read as "does not spend".
 */
import { FINANCE_REC_TEMPLATES } from "@/domain/owner-finance/recommendations";
import type { PlanDecisionType } from "@/domain/owner-budget/types";

export type FinancialCommitment = "NON_COMMITTING" | "COMMITTING_OR_UNCLASSIFIED";

const NON_COMMITTING_BUDGET_DECISIONS: ReadonlySet<string> = new Set(["INVESTIGATE", "COLLECT_EVIDENCE", "BLOCK"]);
const NON_COMMITTING_FINANCE_RECOMMENDATIONS: ReadonlySet<string> = new Set([
  "FINREC_FIX_CURRENCY", "FINREC_IMPROVE_DATA_QUALITY", "FINREC_CONFIRM_BANK_BALANCE", "FINREC_COLLECT_RECEIVABLES",
]);

export function classifyFinancialCommitment(kind: "FINANCE" | "BUDGET", code: string | null | undefined): FinancialCommitment {
  const c = (code ?? "").trim();
  const set = kind === "BUDGET" ? NON_COMMITTING_BUDGET_DECISIONS : NON_COMMITTING_FINANCE_RECOMMENDATIONS;
  return set.has(c) ? "NON_COMMITTING" : "COMMITTING_OR_UNCLASSIFIED";
}

/**
 * The task types a restricted delegate must hold (WorkspaceMembership.allowedTaskTypes, a non-empty list = a restriction; empty = none) to
 * carry out a governed finance/budget action DIRECTLY. Derived only from existing facts, never from a new taxonomy:
 *  - the action's own recorded classification code (finance recommendationCode / budget decisionType), exactly as recorded, and
 *  - for an authoritatively NON_COMMITTING action only (it corrects data, collects evidence, investigates or blocks), the canonical process task
 *    type "process_correction" — the type financial work packages already carry by default (process-task-delegation.service), so the direct and
 *    the packaged route agree.
 * A code this registry does not recognise maps to NOTHING: a restricted delegate cannot execute or be assigned an unrecognised action (fail
 * closed). Owners and administrators are not task-type restricted (assertWithinDelegatedAuthority), exactly as before.
 */
export const NON_COMMITTING_FINANCIAL_TASK_TYPE = "process_correction";

// Exhaustive by construction: adding a PlanDecisionType without classifying it here is a type error.
const KNOWN_BUDGET_DECISIONS: Readonly<Record<PlanDecisionType, true>> = {
  APPROVE: true, BLOCK: true, PAUSE: true, REDUCE: true, INCREASE: true, REALLOCATE: true,
  INVESTIGATE: true, DEFER: true, ESCALATE: true, COLLECT_EVIDENCE: true,
};

// A finance action stores its RECOMMENDATION code (FINREC_*); the template table is keyed by the FINDING code (FIN_*), so the set is built from the values.
const KNOWN_FINANCE_RECOMMENDATIONS: ReadonlySet<string> = new Set(Object.values(FINANCE_REC_TEMPLATES).map((t) => t.recommendationCode));

export function isRecognisedFinancialClassification(kind: "FINANCE" | "BUDGET", code: string | null | undefined): boolean {
  const c = (code ?? "").trim();
  if (!c) return false;
  return kind === "BUDGET" ? Object.prototype.hasOwnProperty.call(KNOWN_BUDGET_DECISIONS, c) : KNOWN_FINANCE_RECOMMENDATIONS.has(c);
}

export function financialActionTaskTypes(kind: "FINANCE" | "BUDGET", code: string | null | undefined): readonly string[] {
  if (!isRecognisedFinancialClassification(kind, code)) return [];
  const c = (code as string).trim();
  return classifyFinancialCommitment(kind, c) === "NON_COMMITTING" ? [c, NON_COMMITTING_FINANCIAL_TASK_TYPE] : [c];
}
