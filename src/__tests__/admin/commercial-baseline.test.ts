import { describe, it, expect } from "vitest";
import { buildCommercialBaseline, type BaselineAccountRow } from "@/domain/admin/commercial-baseline";

const d = (s: string) => new Date(s);
const acct = (p: Partial<BaselineAccountRow> & { userId: string }): BaselineAccountRow => ({ createdAt: d("2026-10-01"), workspaceIds: [], sessionDays: [], ...p });

describe("commercial baseline (genuine external only)", () => {
  it("is zero when no account has verified external provenance, whatever the test accounts did", () => {
    const b = buildCommercialBaseline({
      accounts: [
        acct({ userId: "a", classification: "INTERNAL", workspaceIds: ["w1"], sessionDays: ["2026-10-01", "2026-12-01"] }),
        acct({ userId: "b", workspaceIds: ["w2"] }), // unclassified
        acct({ userId: "c", classification: "QA", workspaceIds: ["w3"] }),
      ],
      diagnosedWorkspaceIds: new Set(["w1", "w2", "w3"]),
      payingWorkspaceIds: new Set(["w1"]),
      qualifiedProspectCount: 0,
      now: d("2026-12-14"),
    });
    expect(b.registeredAccounts).toBe(3);
    expect(b.excludedFromCommercialMetrics).toBe(3);
    expect(b.genuineExternal).toEqual({ registeredUsers: 0, customerBusinesses: 0, qualifiedProspects: 0, activations: 0, retained: 0, paying: 0 });
    expect(b.byClassification.UNCLASSIFIED).toBe(1);
  });

  it("counts only confirmed external accounts for registration, activation, retention and payment", () => {
    const b = buildCommercialBaseline({
      accounts: [
        acct({ userId: "x", classification: "EXTERNAL_CONFIRMED", workspaceIds: ["wx"], sessionDays: ["2026-11-01", "2026-11-09"] }),
        acct({ userId: "y", classification: "EXTERNAL_CONFIRMED", workspaceIds: ["wy"], sessionDays: ["2026-11-01", "2026-11-03"] }),
        acct({ userId: "t", classification: "TRIAL", workspaceIds: ["wt"], sessionDays: ["2026-11-01", "2026-12-01"] }),
      ],
      diagnosedWorkspaceIds: new Set(["wx", "wt"]),
      payingWorkspaceIds: new Set(["wx", "wt"]),
      qualifiedProspectCount: 2,
      now: d("2026-12-14"),
    });
    expect(b.genuineExternal).toEqual({ registeredUsers: 2, customerBusinesses: 2, qualifiedProspects: 2, activations: 1, retained: 1, paying: 1 });
    expect(b.excludedFromCommercialMetrics).toBe(1);
  });
});
