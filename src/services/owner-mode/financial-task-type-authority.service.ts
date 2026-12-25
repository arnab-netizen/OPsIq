/**
 * Task-type authority for governed finance/budget actions. Not a second authorization system: it only supplies the action's task type (derived from its
 * recorded classification, see financialActionTaskTypes) to the canonical assertWithinDelegatedAuthority, with the member's ACTUAL allowed-types list.
 * A non-empty list is a restriction and is never replaced by an empty one; an empty list keeps its canonical meaning (no restriction); owners and
 * administrators are not task-type restricted. An unrecognised classification yields no task type, so a restricted delegate fails closed.
 */
import { financialActionTaskTypes } from "@/domain/owner-mode/financial-action-commitment";

/** The task type under which this member may handle the action, or null (none permitted/derivable). */
export function permittedFinancialTaskType(allowedTaskTypes: readonly string[] | null | undefined, kind: "FINANCE" | "BUDGET", code: string | null | undefined): string | null {
  const allowed = allowedTaskTypes ?? [];
  return financialActionTaskTypes(kind, code).find((t) => allowed.includes(t)) ?? null;
}
