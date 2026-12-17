/**
 * Runtime consumer for workload-transfer levels 3/4: the authority basis is derived from the LIVE standing instruction
 * (evaluateStandingAuthority, which enforces the critical-risk floor), then the pure classifier decides the level.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {}, getDbInstance: vi.fn() }));
vi.mock("@/infra/audit", () => ({ emitAuditEvent: vi.fn() }));

import { withDerivedAuthorityBasis } from "@/services/owner-strategy/command-center.service";
import { composeWealthCommandCenter } from "@/domain/owner-strategy/command-center";
import type { ProposedAction } from "@/domain/owner-strategy/command-center.types";

const instruction = { scope: "ops.routine", allowedActionTypes: ["send_reminder"], forbiddenActionTypes: ["wire_transfer"], maxAmount: null, status: "active", validUntil: null };
const deps = (instr: typeof instruction | null) => ({ db: { ownerStandingInstruction: { findFirst: vi.fn(async () => instr) } } }) as never;

const action = (over: Partial<ProposedAction> = {}): ProposedAction => ({
  label: "Send reminders",
  kind: "fix_operations",
  workPackageKind: "sop_creation",
  assigneeRole: "system",
  financialDecision: "APPROVED",
  downsideRisk: "low",
  capitalRequirement: "low",
  evidenceStrength: "medium",
  standingAuthority: { scope: "ops.routine", actionType: "send_reminder", riskClass: "low" },
  independentVerification: true,
  ...over,
});
const ctx = { workspaceId: "ws1" };

describe("withDerivedAuthorityBasis", () => {
  it("returns an action without a standing descriptor unchanged (existing callers stay at levels 1/2)", async () => {
    const a = action({ standingAuthority: null });
    expect(await withDerivedAuthorityBasis(a, ctx, deps(instruction))).toBe(a);
  });
  it("active matching instruction => standing_instruction basis", async () => {
    expect((await withDerivedAuthorityBasis(action(), ctx, deps(instruction))).authorityBasis).toBe("standing_instruction");
  });
  it("no instruction => owner approves each instance", async () => {
    expect((await withDerivedAuthorityBasis(action(), ctx, deps(null))).authorityBasis).toBe("owner_per_instance");
  });
  it("critical risk never derives standing_instruction even with a matching instruction (G7 floor)", async () => {
    const a = action({ standingAuthority: { scope: "ops.routine", actionType: "send_reminder", riskClass: "critical" } });
    expect((await withDerivedAuthorityBasis(a, ctx, deps(instruction))).authorityBasis).toBe("owner_per_instance");
  });
  it("a forbidden action type is moved outside authority (blocked)", async () => {
    const a = action({ standingAuthority: { scope: "ops.routine", actionType: "wire_transfer", riskClass: "low" } });
    expect((await withDerivedAuthorityBasis(a, ctx, deps(instruction))).withinAuthority).toBe(false);
  });
});

describe("derived basis drives the transfer level end to end", () => {
  const level = (a: ProposedAction) =>
    composeWealthCommandCenter({ mode: "operating", businessName: "Acme", proposedAction: a, alternatives: [] }).workPackage?.maxTransferLevel;
  it("standing + verification => Level 4; per-instance => Level 3; forbidden => Level 5", async () => {
    expect(level(await withDerivedAuthorityBasis(action(), ctx, deps(instruction)))).toBe("LEVEL_4_APPROVED_AUTONOMOUS_ROUTINE_EXECUTION");
    expect(level(await withDerivedAuthorityBasis(action(), ctx, deps(null)))).toBe("LEVEL_3_SEMI_AUTOMATED_EXECUTION");
    expect(level(await withDerivedAuthorityBasis(action({ standingAuthority: { scope: "ops.routine", actionType: "wire_transfer", riskClass: "low" } }), ctx, deps(instruction)))).toBe("LEVEL_5_BLOCKED");
  });
});
