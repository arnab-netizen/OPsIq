/**
 * Learning governance write paths: actor identity and time are established by the server.
 *
 * Defect class (reproduced before the fix): 11 learning write routes accepted a client-supplied actor
 * (reviewerId, rolledBackBy, admittedBy, testedBy, enabledBy) and/or a client-supplied timestamp, so a caller could
 * attribute a review, admission or rollback to someone else, or back-date it. These tests drive the REAL route
 * handlers through the REAL request validator (only authentication and the service layer are replaced) and assert
 *   1. the service receives the verified session actor and a server-clock time, and
 *   2. any client-supplied actor or time field is rejected, not silently used or ignored.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/services/controlled-learning-actor-scope", () => ({
  assertActorMayAccessCandidate: vi.fn(async () => undefined),
  assertActorMayAccessBusiness: vi.fn(async () => undefined),
  filterCandidatesToActorScope: vi.fn(async (_d: unknown, _w: string, _a: string, rows: unknown[]) => rows),
  filterByCandidateToActorScope: vi.fn(async (_d: unknown, _w: string, _a: string, rows: unknown[]) => rows),
}));

const VERIFIED_ACTOR = "ac000001-0000-4000-8000-0000000000aa";
const WS = "aaaaaaaa-aaaa-4000-8000-cccccccccccc";

const m = vi.hoisted(() => ({ calls: [] as Array<{ fn: string; arg: Record<string, unknown> }> }));
const svc = (fn: string, ok: Record<string, unknown>) =>
  vi.fn(async (...a: unknown[]) => { m.calls.push({ fn, arg: a[a.length - 1] as Record<string, unknown> }); return ok; });

vi.mock("@/lib/db", () => ({ db: {}, getDbInstance: vi.fn().mockResolvedValue({}) }));
vi.mock("@/lib/canonical-json-response", () => ({ canonicalJson: (b: unknown, i?: { status?: number }) => ({ body: b, status: i?.status ?? 200 }) }));
vi.mock("@/lib/canonical-route-enforcement", () => ({
  withCanonicalEnforcement: (handler: (c: unknown, p: unknown) => Promise<unknown>) =>
    async (request: Request, params: Record<string, string> = {}) =>
      handler({ request, verifiedActorId: VERIFIED_ACTOR, verifiedWorkspaceId: WS, verifiedCapabilities: new Set() }, params),
}));
vi.mock("@/services/controlled-learning-review.service", () => ({ createReview: svc("createReview", { id: "r1" }), listReviewsForWorkspace: vi.fn(), listReviewsForCandidate: vi.fn() }));
vi.mock("@/services/controlled-learning-rollback.service", () => ({ recordRollbackEvent: svc("recordRollbackEvent", { recorded: true, violations: [], event: {} }), listRollbackEventsForWorkspace: vi.fn(), listRollbackEventsForCandidate: vi.fn() }));
vi.mock("@/services/controlled-learning-admission.service", () => ({ admitCandidate: svc("admitCandidate", { admitted: true, violations: [] }), listAdmissionsForWorkspace: vi.fn(), getAdmission: vi.fn() }));
vi.mock("@/services/controlled-learning-regression.service", () => ({ recordRegressionResult: svc("recordRegressionResult", { recorded: true, violations: [] }), listRegressionResultsForWorkspace: vi.fn(), listRegressionResultsForCandidate: vi.fn() }));
vi.mock("@/services/controlled-learning-rollout.service", () => ({ setRolloutFlag: svc("setRolloutFlag", { set: true, violations: [] }), listRolloutFlagsForWorkspace: vi.fn(), listRolloutFlagsForCandidate: vi.fn() }));
vi.mock("@/services/controlled-learning-attribution.service", () => ({ recordAttributionReview: svc("recordAttributionReview", { recorded: true, violations: [] }), listAttributionReviewsForWorkspace: vi.fn(), listAttributionReviewsForCandidate: vi.fn() }));
vi.mock("@/services/controlled-learning-consent.service", () => ({ recordConsent: svc("recordConsent", { recorded: true, violations: [] }), listConsentForWorkspace: vi.fn(), listConsentRecordsForCandidate: vi.fn() }));
vi.mock("@/services/controlled-learning-harm.service", () => ({ recordHarmEvent: svc("recordHarmEvent", { recorded: true, violations: [] }), listHarmEventsForWorkspace: vi.fn(), listHarmEventsForCandidate: vi.fn() }));
vi.mock("@/services/controlled-learning-privacy.service", () => ({ applyPrivacyControl: svc("applyPrivacyControl", { applied: true, recorded: true, violations: [] }), listPrivacyControlsForWorkspace: vi.fn(), listPrivacyControlsForCandidate: vi.fn() }));
vi.mock("@/services/controlled-learning-rejection.service", () => ({ rejectCandidateFinal: svc("rejectCandidateFinal", { rejected: true, violations: [] }), listRejectionsForWorkspace: vi.fn(), getRejection: vi.fn() }));
vi.mock("@/services/controlled-learning-retention.service", () => ({ setRetentionPolicy: svc("setRetentionPolicy", { set: true, violations: [] }), getRetentionPolicy: vi.fn() }));
vi.mock("@/services/controlled-learning-candidate.service", () => ({ promoteLearningCandidate: svc("promoteLearningCandidate", { promoted: true, violations: [] }), createLearningCandidate: vi.fn(), listLearningCandidatesForWorkspace: vi.fn() }));

type Case = { name: string; path: string; params?: Record<string, string>; body: Record<string, unknown>; fn: string; actorKey?: string; timeKey: string; spoofActor?: string; spoofTime: string };
const C = "cand-1";
const CASES: Case[] = [
  { name: "review", path: "@/app/api/owner/learning-reviews/route", body: { candidateId: C, decision: "APPROVED", reviewNotes: "ok" }, fn: "createReview", actorKey: "reviewerId", timeKey: "reviewedAt", spoofActor: "reviewerId", spoofTime: "reviewedAt" },
  { name: "rollback", path: "@/app/api/owner/learning-rollback-events/route", body: { candidateId: C, rollbackReason: "harm", rollbackCode: "HARM_DETECTED" }, fn: "recordRollbackEvent", actorKey: "rolledBackBy", timeKey: "rolledBackAt", spoofActor: "rolledBackBy", spoofTime: "rolledBackAt" },
  { name: "admission", path: "@/app/api/owner/learning-admissions/route", body: { candidateId: C, sourceLabel: "HUMAN_VERIFIED_CANDIDATE", evidenceOrigin: "owner_manual_entry", admissionNotes: "n" }, fn: "admitCandidate", actorKey: "admittedBy", timeKey: "admittedAt", spoofActor: "admittedBy", spoofTime: "admittedAt" },
  { name: "regression", path: "@/app/api/owner/learning-regression-results/route", body: { candidateId: C, testRunId: "t1", testVerdict: "PASS", regressionScore: 0.5, testNotes: "n" }, fn: "recordRegressionResult", actorKey: "testedBy", timeKey: "testedAt", spoofActor: "testedBy", spoofTime: "testedAt" },
  { name: "rollout", path: "@/app/api/owner/learning-rollout-flags/route", body: { candidateId: C, rolloutStage: "SHADOW", rolloutPct: 10, flagNotes: "n" }, fn: "setRolloutFlag", actorKey: "enabledBy", timeKey: "enabledAt", spoofActor: "enabledBy", spoofTime: "enabledAt" },
  { name: "attribution", path: "@/app/api/owner/learning-attribution-reviews/route", body: { candidateId: C, harmEventId: "h1", verdict: "ATTRIBUTED", confidenceScore: 0.5, reviewNotes: "n" }, fn: "recordAttributionReview", timeKey: "reviewedAt", spoofTime: "reviewedAt" },
  { name: "consent", path: "@/app/api/owner/learning-consent/route", body: { candidateId: C, consentGiven: true, consentScope: "WORKSPACE_ONLY", consentNotes: "n" }, fn: "recordConsent", timeKey: "consentAt", spoofTime: "consentAt" },
  { name: "harm", path: "@/app/api/owner/learning-harm-events/route", body: { candidateId: C, harmType: "DECISION_ERROR", severity: "LOW", harmDescription: "d" }, fn: "recordHarmEvent", timeKey: "detectedAt", spoofTime: "detectedAt" },
  { name: "privacy", path: "@/app/api/owner/learning-privacy/route", body: { candidateId: C, controlType: "REDACT", reason: "r" }, fn: "applyPrivacyControl", timeKey: "appliedAt", spoofTime: "appliedAt" },
  { name: "rejection", path: "@/app/api/owner/learning-rejections/route", body: { candidateId: C, rejectionReason: "r", rejectionCode: "X" }, fn: "rejectCandidateFinal", timeKey: "rejectedAt", spoofTime: "rejectedAt" },
  { name: "retention", path: "@/app/api/owner/learning-retention/route", body: { retentionDays: 30, policyNotes: "n" }, fn: "setRetentionPolicy", timeKey: "appliedAt", spoofTime: "appliedAt" },
  { name: "promote", path: "@/app/api/owner/learning-candidates/[candidateId]/promote/route", params: { candidateId: C }, body: { sourceLabel: "HUMAN_VERIFIED_CANDIDATE" }, fn: "promoteLearningCandidate", timeKey: "approvedAt", spoofTime: "approvedAt" },
];

const req = (body: unknown) => new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
beforeEach(() => { m.calls.length = 0; });

/** The rejection must name the spoofed key as an UNKNOWN field (a missing-field error would pass vacuously). */
async function expectUnknownField(p: Promise<unknown>, key: string) {
  const err = (await p.then(() => null, (e: unknown) => e)) as { message?: string; statusCode?: number; details?: unknown } | null;
  expect(err, "request was accepted").not.toBeNull();
  expect(err!.statusCode).toBe(400);
  const text = `${err!.message} ${JSON.stringify(err!.details ?? {})}`;
  expect(text).toContain("Unknown field");
  expect(text).toContain(key);
}

describe.each(CASES)("learning $name route: server-established actor and time", (c) => {
  it("passes the verified session actor and a server-clock time to the service", async () => {
    const { POST } = await import(c.path) as { POST: (r: Request, p?: unknown) => Promise<{ status: number }> };
    const before = Date.now();
    const res = await POST(req(c.body), c.params);
    expect(res.status).toBeLessThan(300);
    const call = m.calls.find((x) => x.fn === c.fn)!;
    expect(call, "service was not called").toBeTruthy();
    const arg = call.arg;
    if (c.actorKey) expect(arg[c.actorKey] ?? arg.approvedBy).toBe(VERIFIED_ACTOR);
    const t = arg[c.timeKey];
    const ms = t instanceof Date ? t.getTime() : Date.parse(String(t));
    expect(ms).toBeGreaterThanOrEqual(before - 5);
    expect(ms).toBeLessThanOrEqual(Date.now() + 5);
  });

  it("rejects a client-supplied time (back-dating) instead of using it", async () => {
    const { POST } = await import(c.path) as { POST: (r: Request, p?: unknown) => Promise<unknown> };
    await expectUnknownField(POST(req({ ...c.body, [c.spoofTime]: "2020-01-01T00:00:00.000Z" }), c.params), c.spoofTime);
    expect(m.calls.find((x) => x.fn === c.fn)).toBeUndefined();
  });

  if (c.spoofActor) {
    it("rejects a client-supplied actor (attributing the act to someone else)", async () => {
      const { POST } = await import(c.path) as { POST: (r: Request, p?: unknown) => Promise<unknown> };
      await expectUnknownField(POST(req({ ...c.body, [c.spoofActor!]: "someone-else" }), c.params), c.spoofActor!);
      expect(m.calls.find((x) => x.fn === c.fn)).toBeUndefined();
    });
  }
});
