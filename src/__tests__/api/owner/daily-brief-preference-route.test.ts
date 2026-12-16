/** /api/owner/daily-brief-preference: workspace and actor come from the verified context; strict body validation. */
import { describe, it, expect, vi, beforeEach } from "vitest";

const svc = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
const handlers = vi.hoisted(() => ({ list: [] as Array<{ handler: (ctx: unknown) => Promise<unknown>; options: Record<string, unknown> }> }));

vi.mock("@/services/owner-mode/owner-daily-brief.service", async () => {
  const { z } = await import("zod");
  return { DailyBriefPreferenceSchema: z.object({ enabled: z.boolean() }).strict(), getDailyBriefPreference: svc.get, setDailyBriefPreference: svc.set };
});
vi.mock("@/lib/canonical-route-enforcement", () => ({
  withCanonicalEnforcement: (handler: (ctx: unknown) => Promise<unknown>, options: Record<string, unknown>) => { handlers.list.push({ handler, options }); return handler; },
}));
vi.mock("@/lib/canonical-json-response", () => ({ canonicalJson: (data: unknown, o: { status: number }) => ({ data, status: o.status }) }));

import { CAPABILITIES } from "@/domain/constants/capabilities";
import "@/app/api/owner/daily-brief-preference/route";

const [get, put] = [handlers.list[0], handlers.list[1]];
beforeEach(() => { svc.get.mockReset(); svc.set.mockReset(); });

describe("daily brief preference route", () => {
  it("both verbs require owner view and a workspace", () => {
    for (const h of [get, put]) expect(h.options).toMatchObject({ requireCapabilities: [CAPABILITIES.OWNER_VIEW], requireWorkspace: true });
  });
  it("GET reads the verified user's own preference", async () => {
    svc.get.mockResolvedValue({ enabled: false });
    const res = (await get.handler({ verifiedWorkspaceId: "wsV", verifiedActorId: "uV" })) as { status: number };
    expect(svc.get).toHaveBeenCalledWith("wsV", "uV");
    expect(res.status).toBe(200);
  });
  it("PUT writes for the verified workspace/actor only and ignores body-supplied identity", async () => {
    svc.set.mockResolvedValue({ enabled: true, changed: true });
    await put.handler({ verifiedWorkspaceId: "wsV", verifiedActorId: "uV", request: new Request("https://x", { method: "PUT", body: JSON.stringify({ enabled: true }) }) });
    expect(svc.set).toHaveBeenCalledWith({ workspaceId: "wsV", userId: "uV", enabled: true });
    await expect(put.handler({ verifiedWorkspaceId: "wsV", verifiedActorId: "uV", request: new Request("https://x", { method: "PUT", body: JSON.stringify({ enabled: true, userId: "evil" }) }) })).rejects.toBeTruthy();
    await expect(put.handler({ verifiedWorkspaceId: "wsV", verifiedActorId: "uV", request: new Request("https://x", { method: "PUT", body: JSON.stringify({ enabled: "yes" }) }) })).rejects.toBeTruthy();
  });
});
