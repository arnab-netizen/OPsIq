/**
 * Approval-to-execution binding and authoritative financial exposure (pure; no I/O).
 *
 * The owner's APPROVE decision on an owner-approval ProcessExecutionTask is bound to the server-recorded exposure
 * (`costEstimate`) and the task's identity at the moment of approval. Starting the work revalidates that binding: if
 * the exposure, route, level, evidence requirements or scope changed after approval - or the task was never approved
 * through the binding-aware path - execution is refused and fresh owner approval is required. Unknown exposure is
 * bound as UNKNOWN and is never treated as zero.
 */
import { createHash } from "node:crypto";

export interface BindableTask {
  workspaceId: string;
  businessId: string | null;
  taskKey: string;
  executionRoute: string;
  approvalLevel: string;
  requiredEvidence: string[];
  costEstimate: { toString(): string } | string | number | null;
}

/** Exact decimal currency string -> minor units. null = unknown (never zero). Rejects malformed or negative values. */
export function exposureCentsFromCostEstimate(cost: BindableTask["costEstimate"]): bigint | null {
  if (cost === null || cost === undefined) return null;
  const s = (typeof cost === "string" ? cost : String(cost.toString())).trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,}))?$/.exec(s);
  if (!m || m[1] === "-") throw new Error("Task exposure is malformed or negative.");
  const frac = (m[3] ?? "").padEnd(2, "0");
  if (/[1-9]/.test(frac.slice(2))) throw new Error("Task exposure has sub-cent precision.");
  return BigInt(m[2]) * BigInt(100) + BigInt(frac.slice(0, 2));
}

export function approvalBindingHash(t: BindableTask, exposureCents: bigint | null): string {
  const canonical = JSON.stringify([
    t.workspaceId, t.businessId, t.taskKey, t.executionRoute, t.approvalLevel,
    [...t.requiredEvidence].sort(), exposureCents === null ? "UNKNOWN" : exposureCents.toString(),
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

export interface RecordedBinding {
  approvedExposureCents: bigint | null;
  approvedAt: Date | null;
  approvedByUserId: string | null;
  approvalBindingHash: string | null;
}

export type BindingCheck =
  | { ok: true; exposureCents: bigint | null }
  | { ok: false; code: "APPROVAL_BINDING_MISSING" | "APPROVAL_BINDING_BROKEN" | "EXPOSURE_CHANGED"; reason: string };

/** Revalidate, at execution time, that the approval still covers exactly what is about to be executed. */
export function evaluateApprovalBinding(t: BindableTask, b: RecordedBinding): BindingCheck {
  if (!b.approvalBindingHash || !b.approvedAt || !b.approvedByUserId) {
    return { ok: false, code: "APPROVAL_BINDING_MISSING", reason: "This approval is not bound to the task's financial exposure; the owner must approve it again before it can start." };
  }
  let current: bigint | null;
  try { current = exposureCentsFromCostEstimate(t.costEstimate); } catch {
    return { ok: false, code: "APPROVAL_BINDING_BROKEN", reason: "The task's recorded exposure is invalid; the owner must review and approve it again." };
  }
  if ((current === null) !== (b.approvedExposureCents === null) || (current !== null && current !== b.approvedExposureCents)) {
    return { ok: false, code: "EXPOSURE_CHANGED", reason: "The task's financial exposure changed after the owner approved it; fresh owner approval is required." };
  }
  if (approvalBindingHash(t, current) !== b.approvalBindingHash) {
    return { ok: false, code: "APPROVAL_BINDING_BROKEN", reason: "The task changed after the owner approved it; fresh owner approval is required." };
  }
  return { ok: true, exposureCents: current };
}
