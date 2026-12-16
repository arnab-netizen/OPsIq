import { describe, it, expect } from "vitest";
import { decideTransferExecution, type TransferExecutionRequest } from "@/domain/owner-strategy/transfer-execution-gate";

const l3: TransferExecutionRequest = { level: 3, adapterMode: "simulated", amount: 100, exposureLimit: 500, riskClass: "medium", idempotencyKeyAlreadyUsed: false, perInstanceApproval: { granted: true, revoked: false, expired: false }, standingAuthority: null, independentVerification: false, prohibited: false };
const l4: TransferExecutionRequest = { ...l3, level: 4, perInstanceApproval: null, standingAuthority: { outcome: "auto_allow" }, independentVerification: true, riskClass: "low" };

describe("transfer execution gate (G11 L3/L4)", () => {
  it("L3 executes only with a live un-revoked approval", () => {
    expect(decideTransferExecution(l3).decision).toBe("execute");
    for (const a of [null, { granted: false, revoked: false, expired: false }, { granted: true, revoked: true, expired: false }, { granted: true, revoked: false, expired: true }])
      expect(decideTransferExecution({ ...l3, perInstanceApproval: a }).decision).toBe("needs_owner");
  });
  it("L4 executes only with live standing authority, non-high risk and independent verification", () => {
    expect(decideTransferExecution(l4).decision).toBe("execute");
    expect(decideTransferExecution({ ...l4, standingAuthority: { outcome: "needs_approval" } }).decision).toBe("needs_owner");
    expect(decideTransferExecution({ ...l4, standingAuthority: null }).decision).toBe("needs_owner");
    expect(decideTransferExecution({ ...l4, independentVerification: false }).decision).toBe("needs_owner");
    expect(decideTransferExecution({ ...l4, riskClass: "high" }).decision).toBe("needs_owner");
  });
  it("critical risk never executes on its own, at either level", () => {
    expect(decideTransferExecution({ ...l3, riskClass: "critical" }).decision).toBe("needs_owner");
    expect(decideTransferExecution({ ...l4, riskClass: "critical" }).decision).toBe("needs_owner");
  });
  it("refuses live adapters, prohibitions, duplicates and a forbidding standing instruction", () => {
    expect(decideTransferExecution({ ...l4, adapterMode: "live" }).decision).toBe("refuse");
    expect(decideTransferExecution({ ...l4, prohibited: true }).decision).toBe("refuse");
    expect(decideTransferExecution({ ...l4, idempotencyKeyAlreadyUsed: true }).decision).toBe("refuse");
    expect(decideTransferExecution({ ...l4, standingAuthority: { outcome: "forbidden" } }).decision).toBe("refuse");
  });
  it("fails closed on unknown or unbounded exposure and unknown risk", () => {
    for (const amount of [null, undefined, NaN, -1]) expect(decideTransferExecution({ ...l4, amount }).decision).toBe("refuse");
    expect(decideTransferExecution({ ...l4, amount: 501 }).decision).toBe("refuse");
    expect(decideTransferExecution({ ...l4, exposureLimit: null }).decision).toBe("refuse");
    expect(decideTransferExecution({ ...l4, riskClass: "weird" }).decision).toBe("refuse");
    expect(decideTransferExecution({ ...l4, riskClass: null }).decision).toBe("refuse");
  });
});
