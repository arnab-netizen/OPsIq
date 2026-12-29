import { describe, it, expect, vi, beforeEach } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";

/** Typed view of the vi.fn() model mocks on the PrismaClient double. */
const mocks = (p: PrismaClient) => p as unknown as Record<string, Record<string, import("vitest").Mock>>;
import {
  admitCandidate,
  getAdmission,
  listAdmissionsForWorkspace,
} from "@/services/controlled-learning-admission.service";
import {
  rejectCandidateFinal,
  getRejection,
  listRejectionsForWorkspace,
} from "@/services/controlled-learning-rejection.service";

const OUTCOME_DATE = new Date("2026-04-01T00:00:00Z"); // >30 days before any test admittedAt

const makeCandidate = (overrides: object = {}) => ({
  id: "cand-1",
  workspaceId: "ws-1",
  eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
  outcomeRecordedAt: OUTCOME_DATE,
  ...overrides,
});

const makeAdmission = (overrides: object = {}) => ({
  id: "adm-1",
  workspaceId: "ws-1",
  candidateId: "cand-1",
  admittedBy: "user-1",
  admittedAt: new Date("2026-06-19T00:00:00Z"),
  sourceLabel: "outcome-review",
  evidenceOrigin: "KPI-drop",
  eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
  admissionNotes: "Solid evidence",
  ...overrides,
});

const makeRejection = (overrides: object = {}) => ({
  id: "rej-1",
  workspaceId: "ws-1",
  candidateId: "cand-1",
  rejectedBy: "user-1",
  rejectedAt: new Date("2026-06-19T00:00:00Z"),
  rejectionReason: "Insufficient evidence",
  rejectionCode: "EVIDENCE_WEAK",
  ...overrides,
});

const makeMockPrisma = () =>
  ({
    controlledLearningAdmission: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    controlledLearningRejection: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    controlledLearningRollbackEvent: { findFirst: vi.fn().mockResolvedValue(null) }, // rollback guard: this candidate was not rolled back
    controlledLearningCandidate: {
      findFirst: vi.fn(),
    },
    controlledLearningReview: {
      findFirst: vi.fn(),
    },
    controlledLearningHarmEvent: {
      findFirst: vi.fn(),
    },
    controlledLearningCandidateAuditEntry: {
      create: vi.fn().mockResolvedValue({}),
    },
  }) as unknown as PrismaClient;

// ── ADMISSION TESTS ───────────────────────────────────────────────────────────

describe("admitCandidate", () => {
  let mockPrisma: PrismaClient;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("succeeds when candidate is LEARNING_ELIGIBLE_ and not already admitted", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    const admissionRecord = makeAdmission();
    mocks(mockPrisma).controlledLearningAdmission.create.mockResolvedValue(admissionRecord);

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date("2026-06-19T00:00:00Z"),
      sourceLabel: "outcome-review",
      evidenceOrigin: "KPI-drop",
      eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
      admissionNotes: "Solid evidence",
    });

    expect(result.admitted).toBe(true);
    expect(result.violations).toHaveLength(0);
    expect(result.admission).toEqual(admissionRecord);
  });

  it("succeeds with LEARNING_ELIGIBLE_MEDIUM status", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ eligibilityStatus: "LEARNING_ELIGIBLE_HUMAN_REVIEWED" })
    );
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.create.mockResolvedValue(
      makeAdmission({ eligibilityStatus: "LEARNING_ELIGIBLE_HUMAN_REVIEWED" })
    );

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "outcome-review",
      evidenceOrigin: "KPI-drop",
      eligibilityStatus: "LEARNING_ELIGIBLE_HUMAN_REVIEWED",
      admissionNotes: "Moderate evidence",
    });

    expect(result.admitted).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it("returns violation when candidate not found", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(null);

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-missing",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "outcome-review",
      evidenceOrigin: "KPI-drop",
      eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations).toContain("Candidate not found or wrong workspace");
  });

  it("returns violation when eligibility status is LEARNING_INELIGIBLE_*", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ eligibilityStatus: "LEARNING_INELIGIBLE_LOW_EVIDENCE" })
    );

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "outcome-review",
      evidenceOrigin: "KPI-drop",
      eligibilityStatus: "LEARNING_INELIGIBLE_LOW_EVIDENCE",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations[0]).toContain("LEARNING_INELIGIBLE_LOW_EVIDENCE");
  });

  it("returns violation when eligibility status is PENDING", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ eligibilityStatus: "PENDING" })
    );

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "origin",
      eligibilityStatus: "PENDING",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations[0]).toContain("PENDING");
  });

  it("returns violation when candidate already admitted", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(makeAdmission());

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-2",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "origin",
      admissionNotes: "Duplicate",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations).toContain("Candidate already admitted");
  });

  it("does not create admission record when candidate not found", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(null);

    await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-missing",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "origin",
      eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
      admissionNotes: "Notes",
    });

    expect(mocks(mockPrisma).controlledLearningAdmission.create).not.toHaveBeenCalled();
  });

  it("does not create admission record on ineligible status", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ eligibilityStatus: "LEARNING_INELIGIBLE_DUPLICATE" })
    );

    await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "origin",
      eligibilityStatus: "LEARNING_INELIGIBLE_DUPLICATE",
      admissionNotes: "Notes",
    });

    expect(mocks(mockPrisma).controlledLearningAdmission.create).not.toHaveBeenCalled();
  });

  it("enforces workspace isolation — cross-tenant candidate not found", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(null);

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-attacker",
      candidateId: "cand-1",
      admittedBy: "user-attacker",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "origin",
      eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations).toContain("Candidate not found or wrong workspace");
    expect(mocks(mockPrisma).controlledLearningCandidate.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "cand-1", workspaceId: "ws-attacker" } })
    );
  });

  it("passes workspaceId to admission create", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.create.mockResolvedValue(makeAdmission());

    await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date("2026-06-19T00:00:00Z"),
      sourceLabel: "outcome-review",
      evidenceOrigin: "KPI-drop",
      eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
      admissionNotes: "Solid evidence",
    });

    expect(mocks(mockPrisma).controlledLearningAdmission.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ workspaceId: "ws-1" }),
      })
    );
  });

  it("result admission is undefined on failure", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(null);

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-missing",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "origin",
      eligibilityStatus: "LEARNING_ELIGIBLE_VERIFIED_OUTCOME",
      admissionNotes: "Notes",
    });

    expect(result.admission).toBeUndefined();
  });
});

// ── SCENARIO-29: empty/whitespace admittedBy blocked ─────────────────────────

describe("admitCandidate — SCENARIO-29: admittedBy validation", () => {
  let mockPrisma: PrismaClient;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("rejects empty string admittedBy", async () => {
    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "",
      admittedAt: new Date("2026-06-19T00:00:00Z"),
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations[0]).toMatch(/admittedBy/i);
    expect(mocks(mockPrisma).controlledLearningCandidate.findFirst).not.toHaveBeenCalled();
  });

  it("rejects whitespace-only admittedBy", async () => {
    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "   ",
      admittedAt: new Date("2026-06-19T00:00:00Z"),
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations[0]).toMatch(/admittedBy/i);
    expect(mocks(mockPrisma).controlledLearningCandidate.findFirst).not.toHaveBeenCalled();
  });

  it("accepts valid non-empty admittedBy", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.create.mockResolvedValue(makeAdmission());

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "reviewer-abc",
      admittedAt: new Date("2026-06-19T00:00:00Z"),
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(true);
  });
});

// ── HIGH-3: server-side outcome window enforcement ────────────────────────────

describe("admitCandidate — HIGH-3: outcome window", () => {
  let mockPrisma: PrismaClient;
  const ADMITTED_AT = new Date("2026-06-19T00:00:00Z");

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("blocks admission when outcomeRecordedAt is null", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ outcomeRecordedAt: null })
    );

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: ADMITTED_AT,
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations[0]).toMatch(/outcome timestamp/i);
    expect(mocks(mockPrisma).controlledLearningCandidateAuditEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "ADMISSION_BLOCKED_NO_OUTCOME_TIMESTAMP" }),
      })
    );
  });

  it("blocks admission when outcome window < 30 days", async () => {
    const recentOutcome = new Date("2026-06-05T00:00:00Z"); // only 14 days before admittedAt
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ outcomeRecordedAt: recentOutcome })
    );

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: ADMITTED_AT,
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations[0]).toMatch(/outcome window/i);
    expect(mocks(mockPrisma).controlledLearningCandidateAuditEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "ADMISSION_BLOCKED_OUTCOME_WINDOW_NOT_ELAPSED" }),
      })
    );
  });

  it("allows admission when outcome window >= 30 days", async () => {
    const oldOutcome = new Date("2026-04-01T00:00:00Z"); // 79 days before admittedAt
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ outcomeRecordedAt: oldOutcome })
    );
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.create.mockResolvedValue(makeAdmission());

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: ADMITTED_AT,
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(true);
  });

  it("enforces exactly 30-day boundary — 29 days is blocked", async () => {
    const tooRecent = new Date(ADMITTED_AT.getTime() - 29 * 24 * 60 * 60 * 1000);
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ outcomeRecordedAt: tooRecent })
    );

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: ADMITTED_AT,
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(result.violations[0]).toMatch(/outcome window/i);
  });

  it("caller cannot bypass by omitting outcomeRecordedAt — null from DB blocks", async () => {
    // Simulates HIGH-3: even if caller would have previously set outcomeWindowElapsed: true,
    // the server-side check reads from DB and blocks if null
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ outcomeRecordedAt: null })
    );

    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: ADMITTED_AT,
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(mocks(mockPrisma).controlledLearningAdmission.create).not.toHaveBeenCalled();
  });
});

// ── getAdmission ──────────────────────────────────────────────────────────────

describe("getAdmission", () => {
  let mockPrisma: PrismaClient;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("returns admission when found", async () => {
    const record = makeAdmission();
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(record);

    const result = await getAdmission(mockPrisma, "ws-1", "cand-1");
    expect(result).toEqual(record);
  });

  it("returns null when not found", async () => {
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);

    const result = await getAdmission(mockPrisma, "ws-1", "cand-99");
    expect(result).toBeNull();
  });

  it("queries with correct workspaceId and candidateId", async () => {
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);

    await getAdmission(mockPrisma, "ws-2", "cand-5");
    expect(mocks(mockPrisma).controlledLearningAdmission.findFirst).toHaveBeenCalledWith({
      where: { workspaceId: "ws-2", candidateId: "cand-5" },
    });
  });
});

// ── listAdmissionsForWorkspace ────────────────────────────────────────────────

describe("listAdmissionsForWorkspace", () => {
  let mockPrisma: PrismaClient;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("returns all admissions for workspace", async () => {
    const records = [makeAdmission(), makeAdmission({ id: "adm-2", candidateId: "cand-2" })];
    mocks(mockPrisma).controlledLearningAdmission.findMany.mockResolvedValue(records);

    const result = await listAdmissionsForWorkspace(mockPrisma, "ws-1");
    expect(result).toHaveLength(2);
  });

  it("returns empty array when no admissions", async () => {
    mocks(mockPrisma).controlledLearningAdmission.findMany.mockResolvedValue([]);

    const result = await listAdmissionsForWorkspace(mockPrisma, "ws-empty");
    expect(result).toHaveLength(0);
  });

  it("queries with correct workspaceId", async () => {
    mocks(mockPrisma).controlledLearningAdmission.findMany.mockResolvedValue([]);

    await listAdmissionsForWorkspace(mockPrisma, "ws-specific");
    expect(mocks(mockPrisma).controlledLearningAdmission.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-specific" },
    });
  });
});

// ── REJECTION TESTS ───────────────────────────────────────────────────────────

describe("rejectCandidateFinal", () => {
  let mockPrisma: PrismaClient;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("succeeds when candidate found, not rejected, not admitted", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    const rejectionRecord = makeRejection();
    mocks(mockPrisma).controlledLearningRejection.create.mockResolvedValue(rejectionRecord);

    const result = await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      rejectedBy: "user-1",
      rejectedAt: new Date("2026-06-19T00:00:00Z"),
      rejectionReason: "Insufficient evidence",
      rejectionCode: "EVIDENCE_WEAK",
    });

    expect(result.rejected).toBe(true);
    expect(result.violations).toHaveLength(0);
    expect(result.rejection).toEqual(rejectionRecord);
  });

  it("returns violation when candidate not found", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(null);

    const result = await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-missing",
      rejectedBy: "user-1",
      rejectedAt: new Date(),
      rejectionReason: "reason",
      rejectionCode: "CODE",
    });

    expect(result.rejected).toBe(false);
    expect(result.violations).toContain("Candidate not found or wrong workspace");
  });

  it("returns violation when candidate already rejected", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(makeRejection());

    const result = await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      rejectedBy: "user-2",
      rejectedAt: new Date(),
      rejectionReason: "Duplicate rejection",
      rejectionCode: "DUPLICATE",
    });

    expect(result.rejected).toBe(false);
    expect(result.violations).toContain("Candidate already rejected");
  });

  it("returns violation when candidate already admitted", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(makeAdmission());

    const result = await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      rejectedBy: "user-1",
      rejectedAt: new Date(),
      rejectionReason: "Changed mind",
      rejectionCode: "POST_ADMIT",
    });

    expect(result.rejected).toBe(false);
    expect(result.violations[0]).toContain("already admitted");
  });

  it("does not create rejection record when candidate not found", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(null);

    await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-missing",
      rejectedBy: "user-1",
      rejectedAt: new Date(),
      rejectionReason: "reason",
      rejectionCode: "CODE",
    });

    expect(mocks(mockPrisma).controlledLearningRejection.create).not.toHaveBeenCalled();
  });

  it("does not create rejection record when already rejected", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(makeRejection());

    await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      rejectedBy: "user-2",
      rejectedAt: new Date(),
      rejectionReason: "reason",
      rejectionCode: "CODE",
    });

    expect(mocks(mockPrisma).controlledLearningRejection.create).not.toHaveBeenCalled();
  });

  it("does not create rejection record when already admitted", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(makeAdmission());

    await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      rejectedBy: "user-1",
      rejectedAt: new Date(),
      rejectionReason: "reason",
      rejectionCode: "CODE",
    });

    expect(mocks(mockPrisma).controlledLearningRejection.create).not.toHaveBeenCalled();
  });

  it("enforces workspace isolation — cross-tenant candidate not found", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(null);

    const result = await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-attacker",
      candidateId: "cand-1",
      rejectedBy: "attacker",
      rejectedAt: new Date(),
      rejectionReason: "reason",
      rejectionCode: "CODE",
    });

    expect(result.rejected).toBe(false);
    expect(result.violations).toContain("Candidate not found or wrong workspace");
    expect(mocks(mockPrisma).controlledLearningCandidate.findFirst).toHaveBeenCalledWith({
      where: { id: "cand-1", workspaceId: "ws-attacker" },
    });
  });

  it("passes workspaceId to rejection create", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningRejection.create.mockResolvedValue(makeRejection());

    await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      rejectedBy: "user-1",
      rejectedAt: new Date(),
      rejectionReason: "reason",
      rejectionCode: "CODE",
    });

    expect(mocks(mockPrisma).controlledLearningRejection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ workspaceId: "ws-1" }),
      })
    );
  });

  it("result rejection is undefined on failure", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(null);

    const result = await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-missing",
      rejectedBy: "user-1",
      rejectedAt: new Date(),
      rejectionReason: "reason",
      rejectionCode: "CODE",
    });

    expect(result.rejection).toBeUndefined();
  });
});

// ── getRejection ──────────────────────────────────────────────────────────────

describe("getRejection", () => {
  let mockPrisma: PrismaClient;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("returns rejection when found", async () => {
    const record = makeRejection();
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(record);

    const result = await getRejection(mockPrisma, "ws-1", "cand-1");
    expect(result).toEqual(record);
  });

  it("returns null when not found", async () => {
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(null);

    const result = await getRejection(mockPrisma, "ws-1", "cand-99");
    expect(result).toBeNull();
  });

  it("queries with correct workspaceId and candidateId", async () => {
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(null);

    await getRejection(mockPrisma, "ws-3", "cand-7");
    expect(mocks(mockPrisma).controlledLearningRejection.findFirst).toHaveBeenCalledWith({
      where: { workspaceId: "ws-3", candidateId: "cand-7" },
    });
  });
});

// ── listRejectionsForWorkspace ────────────────────────────────────────────────

describe("listRejectionsForWorkspace", () => {
  let mockPrisma: PrismaClient;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("returns all rejections for workspace", async () => {
    const records = [makeRejection(), makeRejection({ id: "rej-2", candidateId: "cand-2" })];
    mocks(mockPrisma).controlledLearningRejection.findMany.mockResolvedValue(records);

    const result = await listRejectionsForWorkspace(mockPrisma, "ws-1");
    expect(result).toHaveLength(2);
  });

  it("returns empty array when no rejections", async () => {
    mocks(mockPrisma).controlledLearningRejection.findMany.mockResolvedValue([]);

    const result = await listRejectionsForWorkspace(mockPrisma, "ws-empty");
    expect(result).toHaveLength(0);
  });

  it("queries with correct workspaceId", async () => {
    mocks(mockPrisma).controlledLearningRejection.findMany.mockResolvedValue([]);

    await listRejectionsForWorkspace(mockPrisma, "ws-specific");
    expect(mocks(mockPrisma).controlledLearningRejection.findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-specific" },
    });
  });
});

// ── AUDIT EMISSION TESTS ──────────────────────────────────────────────────────

describe("audit emission — admitCandidate", () => {
  let mockPrisma: PrismaClient;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("emits ADMISSION_CREATED audit entry on success", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.create.mockResolvedValue(makeAdmission());

    await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date("2026-06-19T00:00:00Z"),
      sourceLabel: "outcome-review",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Solid evidence",
    });

    expect(mocks(mockPrisma).controlledLearningCandidateAuditEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          workspaceId: "ws-1",
          candidateId: "cand-1",
          action: "ADMISSION_CREATED",
        }),
      })
    );
  });

  it("emits ADMISSION_BLOCKED_INELIGIBLE audit on ineligible status", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(
      makeCandidate({ eligibilityStatus: "LEARNING_INELIGIBLE_LOW_EVIDENCE" })
    );

    await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(mocks(mockPrisma).controlledLearningCandidateAuditEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          workspaceId: "ws-1",
          candidateId: "cand-1",
          action: "ADMISSION_BLOCKED_INELIGIBLE",
        }),
      })
    );
  });

  it("emits ADMISSION_BLOCKED_NO_APPROVED_REVIEW when review missing", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue(null);

    await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(mocks(mockPrisma).controlledLearningCandidateAuditEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "ADMISSION_BLOCKED_NO_APPROVED_REVIEW",
          workspaceId: "ws-1",
          candidateId: "cand-1",
        }),
      })
    );
  });

  it("emits ADMISSION_BLOCKED_CRITICAL_HARM when unmitigated critical harm exists", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue({ id: "harm-1" });

    await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    expect(mocks(mockPrisma).controlledLearningCandidateAuditEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "ADMISSION_BLOCKED_CRITICAL_HARM",
          workspaceId: "ws-1",
          candidateId: "cand-1",
        }),
      })
    );
  });

  it("success-path audit failure is NOT swallowed: the admission is not reported as admitted (it commits atomically with its audit entry; see the [db] integrity test)", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.create.mockResolvedValue(makeAdmission());
    mocks(mockPrisma).controlledLearningCandidateAuditEntry.create.mockRejectedValue(
      new Error("DB down")
    );

    await expect(admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "outcome-review",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Solid evidence",
    })).rejects.toThrow("DB down");
  });

  it("audit entry includes workspaceId on success", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningReview.findFirst.mockResolvedValue({ id: "rev-1", decision: "APPROVED" });
    mocks(mockPrisma).controlledLearningHarmEvent.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.create.mockResolvedValue(makeAdmission());

    await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "KPI-drop",
      admissionNotes: "Notes",
    });

    const auditCall = mocks(mockPrisma).controlledLearningCandidateAuditEntry.create.mock.calls.find(
      (c: { data?: { action?: string } }[]) => c[0]?.data?.action === "ADMISSION_CREATED"
    );
    expect(auditCall).toBeDefined();
    expect(auditCall[0].data.workspaceId).toBe("ws-1");
  });

  it("no audit for forbidden origin guard (candidateId not yet confirmed)", async () => {
    const result = await admitCandidate(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      admittedBy: "user-1",
      admittedAt: new Date(),
      sourceLabel: "label",
      evidenceOrigin: "public_source_unverified",
      admissionNotes: "Notes",
    });

    expect(result.admitted).toBe(false);
    expect(mocks(mockPrisma).controlledLearningCandidateAuditEntry.create).not.toHaveBeenCalled();
  });
});

describe("audit emission — rejectCandidateFinal", () => {
  let mockPrisma: PrismaClient;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
  });

  it("emits REJECTION_CREATED audit entry on success", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningRejection.create.mockResolvedValue(makeRejection());

    await rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      rejectedBy: "user-1",
      rejectedAt: new Date(),
      rejectionReason: "Insufficient evidence",
      rejectionCode: "EVIDENCE_WEAK",
    });

    expect(mocks(mockPrisma).controlledLearningCandidateAuditEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "REJECTION_CREATED",
          workspaceId: "ws-1",
          candidateId: "cand-1",
        }),
      })
    );
  });

  // Owner-approved requirement (29 Dec): a final rejection and its durable audit record commit atomically. The previous
  // best-effort specification ("audit failure does not block rejection success") is superseded. A mock cannot prove the rollback;
  // the real-database proof is src/__tests__/isolation/learning-final-rejection-lifecycle.db.test.ts (audit-store failure case).
  it("audit emission failure fails the rejection: it is never reported as committed without its audit record", async () => {
    mocks(mockPrisma).controlledLearningCandidate.findFirst.mockResolvedValue(makeCandidate());
    mocks(mockPrisma).controlledLearningRejection.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningAdmission.findFirst.mockResolvedValue(null);
    mocks(mockPrisma).controlledLearningRejection.create.mockResolvedValue(makeRejection());
    mocks(mockPrisma).controlledLearningCandidateAuditEntry.create.mockRejectedValue(
      new Error("DB down")
    );

    await expect(rejectCandidateFinal(mockPrisma, {
      workspaceId: "ws-1",
      candidateId: "cand-1",
      rejectedBy: "user-1",
      rejectedAt: new Date(),
      rejectionReason: "reason",
      rejectionCode: "CODE",
    })).rejects.toThrow("DB down");
  });
});
