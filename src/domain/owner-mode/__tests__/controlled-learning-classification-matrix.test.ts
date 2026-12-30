import { describe, it, expect } from "vitest";
import { classifyLearningCandidate, ELIGIBILITY_ALLOWS_PROMOTION, type ControlledLearningCandidateInput } from "../controlled-learning";

/**
 * Classification consistency matrix: for EVERY combination of the rule-driving inputs, the returned status must agree with
 * `eligible` (a promotable status if and only if eligible), and an eligible result must carry no violation or rejection reason.
 * The persisted status is what promotion trusts, so this is the invariant that protects the stored value.
 */
const WS = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function input(o: { rec?: Record<string, unknown>; top?: Record<string, unknown> } = {}): ControlledLearningCandidateInput {
  return {
    workspaceId: WS, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", publicSourceFullTextVerified: false,
    originatingWorkspaceId: WS, involvesSafetyRelatedFailure: false, hasConflictingEvidence: false,
    candidateRecord: {
      ownerDecisionId: "d1", ownerDecisionVerdict: "approved", ownerDecisionWorkspaceId: WS, actionId: "a1", actionWasTaken: true,
      actionWorkspaceId: WS, outcomeId: "o1", outcomeWindowElapsed: true, outcomeWorkspaceId: WS,
      humanApprovedBy: "u1", humanApprovedAt: "2026-12-29T00:00:00.000Z", humanReviewWorkspaceId: WS, ...(o.rec ?? {}),
    },
    ...(o.top ?? {}),
  } as ControlledLearningCandidateInput;
}

describe("classifyLearningCandidate: status/eligible consistency", () => {
  it("control: a consistent record is eligible with a promotable status and no violation", () => {
    const r = classifyLearningCandidate(input());
    expect(r).toMatchObject({ eligible: true, status: "LEARNING_ELIGIBLE_HUMAN_REVIEWED", violations: [], rejectionReasons: [] });
  });

  it("control: a real-source candidate with full-text verification and approval is eligible", () => {
    const r = classifyLearningCandidate(input({ top: { sourceLabel: "REAL_SOURCE_BACKED_CANDIDATE", publicSourceFullTextVerified: true } }));
    expect(r).toMatchObject({ eligible: true, status: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME" });
  });

  const wsFields = ["ownerDecisionWorkspaceId", "actionWorkspaceId", "outcomeWorkspaceId", "humanReviewWorkspaceId"];
  const idFields = ["ownerDecisionId", "actionId", "outcomeId"];

  for (const f of wsFields) it(`a ${f} mismatch is held at a non-promotable status with the reason recorded (the reported contradiction)`, () => {
    const r = classifyLearningCandidate(input({ rec: { [f]: OTHER } }));
    expect(r.eligible).toBe(false); expect(r.allowsPromotion).toBe(false);
    expect(ELIGIBILITY_ALLOWS_PROMOTION[r.status]).toBe(false);
    expect(r.status).toBe("LEARNING_INELIGIBLE_UNVERIFIED");
    expect(r.violations.length).toBeGreaterThan(0); expect(r.rejectionReasons).toContain("RECORD_VALIDATION_FAILED");
  });
  for (const f of idFields) for (const blank of ["", "   "]) it(`a blank ${f} (${JSON.stringify(blank)}) is held at a non-promotable status`, () => {
    const r = classifyLearningCandidate(input({ rec: { [f]: blank } }));
    expect(r.eligible).toBe(false); expect(ELIGIBILITY_ALLOWS_PROMOTION[r.status]).toBe(false); expect(r.rejectionReasons).toContain("RECORD_VALIDATION_FAILED");
  });

  it("a record violation never downgrades a terminal or specific ineligible verdict (cross-tenant origin, AI, synthetic, safety, no decision)", () => {
    expect(classifyLearningCandidate(input({ rec: { ownerDecisionWorkspaceId: OTHER }, top: { originatingWorkspaceId: OTHER } })).status).toBe("LEARNING_INELIGIBLE_CROSS_TENANT");
    expect(classifyLearningCandidate(input({ rec: { actionWorkspaceId: OTHER }, top: { evidenceOrigin: "ai_generated" } })).status).toBe("LEARNING_INELIGIBLE_AI_GENERATED");
    expect(classifyLearningCandidate(input({ rec: { actionWorkspaceId: OTHER }, top: { evidenceOrigin: "synthetic_benchmark" } })).status).toBe("LEARNING_INELIGIBLE_SYNTHETIC");
    expect(classifyLearningCandidate(input({ rec: { actionWorkspaceId: OTHER }, top: { involvesSafetyRelatedFailure: true } })).status).toBe("LEARNING_INELIGIBLE_SAFETY_RELATED");
    expect(classifyLearningCandidate(input({ rec: { ownerDecisionVerdict: "rejected" } })).status).toBe("LEARNING_INELIGIBLE_NO_OWNER_DECISION");
  });

  it("exhaustive matrix: status is promotable if and only if eligible; eligible implies no violation and no rejection reason", () => {
    const wsOpts = [WS, OTHER], idOpts = ["x", " "], verdicts = ["approved", "rejected", "deferred"], bools = [true, false];
    const origins = ["owner_manual_entry", "system_computed", "ai_generated", "synthetic_benchmark", "search_snippet_only"];
    const labels = ["SYNTHETIC_ONLY_CANDIDATE", "HUMAN_VERIFIED_CANDIDATE", "REAL_SOURCE_BACKED_CANDIDATE"];
    const approvals: Array<[string | null, string | null]> = [["u1", "2026-12-29T00:00:00.000Z"], [null, null], ["u1", null], [" ", "2026-12-29T00:00:00.000Z"]];
    let n = 0, eligibleCount = 0;
    for (const ws1 of wsOpts) for (const ws2 of wsOpts) for (const id1 of idOpts) for (const id2 of idOpts)
    for (const verdict of verdicts) for (const taken of bools) for (const elapsed of bools) for (const conflict of bools)
    for (const safety of bools) for (const origin of origins) for (const label of labels) for (const [by, at] of approvals) for (const orig of wsOpts) {
      const r = classifyLearningCandidate(input({
        rec: { ownerDecisionWorkspaceId: ws1, humanReviewWorkspaceId: ws2, ownerDecisionId: id1, actionId: id2, ownerDecisionVerdict: verdict, actionWasTaken: taken, outcomeWindowElapsed: elapsed, humanApprovedBy: by, humanApprovedAt: at },
        top: { hasConflictingEvidence: conflict, involvesSafetyRelatedFailure: safety, evidenceOrigin: origin, sourceLabel: label, originatingWorkspaceId: orig, publicSourceFullTextVerified: label === "REAL_SOURCE_BACKED_CANDIDATE" },
      }));
      n++;
      const promotable = ELIGIBILITY_ALLOWS_PROMOTION[r.status];
      if (promotable !== r.eligible || r.allowsPromotion !== r.eligible || (r.eligible && (r.violations.length > 0 || r.rejectionReasons.length > 0))) {
        throw new Error(`inconsistent: ${JSON.stringify({ ws1, ws2, id1, id2, verdict, taken, elapsed, conflict, safety, origin, label, by, at, orig, r })}`);
      }
      if (r.eligible) eligibleCount++;
    }
    expect(n).toBe(2 * 2 * 2 * 2 * 3 * 2 * 2 * 2 * 2 * 5 * 3 * 4 * 2);
    expect(eligibleCount).toBeGreaterThan(0);   // the matrix reaches eligible results, so the invariant is not vacuous
  });
});
