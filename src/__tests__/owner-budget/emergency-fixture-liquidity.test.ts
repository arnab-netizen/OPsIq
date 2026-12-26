/**
 * The cash-risk (EMERGENCY) browser fixture, pinned at the domain level with independently calculated arithmetic.
 * Fixture: cash in hand 50,000; statutory reserve 50,000; payroll 420,000 due in 5 days.
 *   bank UNKNOWN  -> liquidity incomplete: the plan ABSTAINS (no free-cash figure, no breach, no EMERGENCY, no offensive mode)
 *   bank 0        -> liquid funds 50,000; free cash 50,000 - 50,000 - 420,000 = -420,000; reserve (50,000) is not exceeded by 50,000 but
 *                    the payroll is uncovered -> EMERGENCY
 * The abstention is correct product behaviour (see liquidity-budget-gate.test.ts); the browser fixture therefore supplies an explicit bank balance.
 */
import { describe, it, expect } from "vitest";
import { classifyBudgetMode } from "@/domain/owner-budget";

const CASH = 50_000; const RESERVE = 50_000; const PAYROLL = 420_000;
const assess = (finance: Record<string, number>) => classifyBudgetMode({
  finance: { periodStart: "2026-05-01", periodEnd: "2026-05-31", currency: "INR", revenue: 100_000, ...finance },
  statutoryReserveRequired: RESERVE, obligations: [{ amount: PAYROLL, dueInDays: 5 }], dataConfidence: "OPERATIONAL",
} as never);

describe("EMERGENCY fixture liquidity", () => {
  it("unknown bank balance: the plan abstains — no definitive emergency, no invented free cash, never an offensive mode", () => {
    const r = assess({ cashOnHand: CASH });
    expect(r.cash.liquidityComplete).toBe(false);
    expect(r.cash.freeCashAfterObligations).toBeNull();
    expect(r.primaryMode).not.toBe("EMERGENCY");
    expect(["GROW", "SCALE"]).not.toContain(r.primaryMode);
  });

  it("explicit bank balance of 0: the uncovered payroll is a definitive EMERGENCY with the independently calculated free cash", () => {
    const r = assess({ cashOnHand: CASH, bankBalance: 0 });
    expect(r.cash.liquidityComplete).toBe(true);
    expect(r.cash.freeCashAfterObligations).toBe(CASH + 0 - RESERVE - PAYROLL); // -420,000
    expect(r.primaryMode).toBe("EMERGENCY");
  });

  it("a bank balance that covers the payroll is not an emergency (the fixture's EMERGENCY depends on the stated position, not on a default)", () => {
    const r = assess({ cashOnHand: CASH, bankBalance: 600_000 });
    expect(r.cash.freeCashAfterObligations).toBe(CASH + 600_000 - RESERVE - PAYROLL); // +180,000
    expect(r.primaryMode).not.toBe("EMERGENCY");
  });
});
