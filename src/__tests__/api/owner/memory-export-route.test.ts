/** GET /api/owner/memory-export: owner-manage + workspace required; workspace/actor come from the verified context only. */
import { describe, it, expect, vi } from "vitest";

const exportOwnerMemory = vi.hoisted(() => vi.fn());
const captured = vi.hoisted(() => ({ options: undefined as Record<string, unknown> | undefined, handler: undefined as ((ctx: unknown) => Promise<unknown>) | undefined }));

vi.mock("@/services/owner-mode/owner-memory-export.service", () => ({ exportOwnerMemory }));
vi.mock("@/lib/canonical-route-enforcement", () => ({
  withCanonicalEnforcement: (handler: (ctx: unknown) => Promise<unknown>, options: Record<string, unknown>) => {
    captured.handler = handler; captured.options = options; return handler;
  },
}));
vi.mock("@/lib/canonical-json-response", () => ({
  canonicalJson: (data: unknown, o: { status: number; headers?: Record<string, string> }) => ({ data, status: o.status, headers: o.headers }),
}));

import "@/app/api/owner/memory-export/route";
import { CAPABILITIES } from "@/domain/constants/capabilities";

describe("GET /api/owner/memory-export", () => {
  it("requires OWNER_MANAGE and a workspace", () => {
    expect(captured.options).toMatchObject({ requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true });
  });
  it("exports for the verified workspace and actor only, as a JSON attachment", async () => {
    exportOwnerMemory.mockResolvedValue({ approvals: [], operatingMemory: [] });
    const res = (await captured.handler!({ verifiedWorkspaceId: "wsV", verifiedActorId: "uV", request: new Request("https://x/api/owner/memory-export?workspaceId=evil") })) as { status: number; headers: Record<string, string> };
    expect(exportOwnerMemory).toHaveBeenCalledWith({ workspaceId: "wsV", actorId: "uV" });
    expect(res.status).toBe(200);
    expect(res.headers["Content-Disposition"]).toMatch(/attachment/);
  });
});
