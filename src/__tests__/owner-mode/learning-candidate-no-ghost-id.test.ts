import { describe, it, expect, vi } from "vitest";

const { updateMany } = vi.hoisted(() => ({ updateMany: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { ownerActionOutcome: { updateMany, findFirst: vi.fn().mockResolvedValue(null) } }, getDbInstance: vi.fn().mockResolvedValue({}) }));
vi.mock("@/infra/audit", () => ({ emitAuditEvent: vi.fn() }));

import { determineAndCreateLearningCandidate } from "@/services/owner-mode/owner-outcome-verification.service";
import {
  AiMutationAttemptStatus, AttributionStatus, ImplementationQualityStatus,
  OwnerLearningApproval, ProfitImpactConfidence, ProofGateStatus,
} from "@/domain/execution/learning-gate";

describe("determineAndCreateLearningCandidate", () => {
  it("writes no candidate reference when no outcome/task/approval chain exists, even when every gate fact is favourable", async () => {
    const id = await determineAndCreateLearningCandidate("ws", "out-1", "SUCCESS", "actor", {
      proofStatus: ProofGateStatus.ACCEPTED, proofRequired: true,
      implementationQuality: ImplementationQualityStatus.HIGH_QUALITY,
      attributionStatus: AttributionStatus.DIRECT, profitImpactRequired: false,
      profitImpactConfidence: ProfitImpactConfidence.MEASURED,
      ownerLearningApproval: OwnerLearningApproval.APPROVED, aiMutationAttempt: AiMutationAttemptStatus.NONE,
    });
    expect(id).toBeNull();
    expect(updateMany).not.toHaveBeenCalled();
  });
});
