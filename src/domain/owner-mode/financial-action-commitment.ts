/**
 * Authoritative classification of whether a governed finance/budget action can commit money, derived ONLY from the action's own
 * recorded classification (budget decisionType / finance recommendationCode) — never from an absent exposure or an absent spending limit.
 *
 * An action may be executed with an UNKNOWN exposure by a restricted delegate only when it is explicitly classified NON_COMMITTING
 * (it investigates, collects evidence, blocks, or corrects data — it moves no money). Every other value, including any value this
 * registry does not know, is COMMITTING_OR_UNCLASSIFIED and fails closed: unknown is never read as "does not spend".
 */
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
