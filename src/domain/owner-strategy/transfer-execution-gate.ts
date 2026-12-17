/**
 * Execution gate for workload-transfer Levels 3 and 4 (G11, owner decision 2026-12-16). Pure and deterministic: given the
 * classified level and the CURRENT authority facts (re-read by the caller at execution time, never cached from planning),
 * it decides whether a delegated execution may proceed, must wait for the owner, or is refused.
 *   Level 3 — semi-automated execution after explicit human approval: needs a live per-instance approval.
 *   Level 4 — explicitly pre-authorised, low-risk routine execution: needs a live standing instruction covering the action
 *             (scope, risk class low/medium, amount within the instruction's bound) AND independent verification.
 * Both levels additionally require: an adapter that is SIMULATED (no real payment, communication or external mutation can
 * run through this gate in this phase), a bounded financial exposure within the stated limit, and an unused idempotency key.
 * Anything unknown fails closed. It never grants authority; it only checks that authority which already exists still holds.
 */
export type ExecutionLevel = 3 | 4;
export type ExecutionDecision = { decision: "execute" | "needs_owner" | "refuse"; reasons: string[] };

export interface TransferExecutionRequest {
  level: ExecutionLevel;
  adapterMode: "simulated" | "live";
  /** Financial exposure of this execution; null/undefined = unknown. */
  amount: number | null | undefined;
  /** Hard ceiling on exposure for this delegated execution (owner-set); null = none set. */
  exposureLimit: number | null | undefined;
  riskClass: string | null | undefined;
  idempotencyKeyAlreadyUsed: boolean;
  /** Level 3: the per-instance owner approval, re-read now. */
  perInstanceApproval: { granted: boolean; revoked: boolean; expired: boolean } | null;
  /** Level 4: the standing instruction, re-evaluated now (see evaluateStandingInstruction). */
  standingAuthority: { outcome: "auto_allow" | "needs_approval" | "forbidden" } | null;
  independentVerification: boolean;
  /** An explicit prohibition covering this action (a "do not" rule, compliance block, etc.). */
  prohibited: boolean;
}

const KNOWN_RISK = new Set(["low", "medium", "high", "critical"]);

export function decideTransferExecution(r: TransferExecutionRequest): ExecutionDecision {
  const refuse: string[] = [];
  if (r.prohibited) refuse.push("An explicit prohibition covers this action.");
  if (r.adapterMode !== "simulated") refuse.push("Only simulated adapters may run in this phase; no real payment, communication or external change.");
  if (r.idempotencyKeyAlreadyUsed) refuse.push("This execution was already performed (duplicate).");
  if (r.amount == null || !Number.isFinite(r.amount) || r.amount < 0) refuse.push("Financial exposure is unknown; failing closed.");
  else if (r.exposureLimit == null || r.amount > r.exposureLimit) refuse.push("Exposure exceeds the owner-set limit (or no limit is set).");
  if (r.riskClass == null || !KNOWN_RISK.has(r.riskClass)) refuse.push("Risk class is unknown; failing closed.");
  if (r.standingAuthority?.outcome === "forbidden") refuse.push("A standing instruction forbids this action.");
  if (refuse.length > 0) return { decision: "refuse", reasons: refuse };

  if (r.riskClass === "critical") return { decision: "needs_owner", reasons: ["Critical-risk work always needs the owner's explicit approval."] };

  if (r.level === 3) {
    const a = r.perInstanceApproval;
    if (!a || !a.granted || a.revoked || a.expired) return { decision: "needs_owner", reasons: ["Level 3 needs a live, un-revoked owner approval for this instance."] };
    return { decision: "execute", reasons: [] };
  }
  // Level 4
  const reasons: string[] = [];
  if (r.riskClass === "high") reasons.push("Level 4 is for low/medium-risk routine work only.");
  if (r.standingAuthority?.outcome !== "auto_allow") reasons.push("No live standing instruction covers this action.");
  if (!r.independentVerification) reasons.push("Level 4 requires independent verification.");
  return reasons.length > 0 ? { decision: "needs_owner", reasons } : { decision: "execute", reasons: [] };
}
