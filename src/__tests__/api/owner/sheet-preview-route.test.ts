/** GET /api/owner/sheet-preview: OWNER_MANAGE + workspace; identity only from the verified context; query validated. */
import { describe, it, expect, vi } from "vitest";

const read = vi.hoisted(() => vi.fn());
const captured = vi.hoisted(() => ({ options: undefined as Record<string, unknown> | undefined, handler: undefined as ((ctx: unknown) => Promise<unknown>) | undefined }));
vi.mock("@/services/external-systems/governed-sheet-read.service", () => ({ readAllowlistedSheet: read }));
vi.mock("@/lib/canonical-route-enforcement", () => ({
  withCanonicalEnforcement: (h: (ctx: unknown) => Promise<unknown>, o: Record<string, unknown>) => { captured.handler = h; captured.options = o; return h; },
}));
vi.mock("@/lib/canonical-json-response", () => ({ canonicalJson: (data: unknown, o: { status: number }) => ({ data, status: o.status }) }));

import "@/app/api/owner/sheet-preview/route";
import { CAPABILITIES } from "@/domain/constants/capabilities";

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
describe("GET /api/owner/sheet-preview", () => {
  it("requires OWNER_MANAGE and a workspace", () => {
    expect(captured.options).toMatchObject({ requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true });
  });
  it("reads for the verified workspace/actor only", async () => {
    read.mockResolvedValue({ totalRows: 0 });
    const res = (await captured.handler!({ verifiedWorkspaceId: "wsV", verifiedActorId: "uV", request: new Request(`https://x/api/owner/sheet-preview?connectionId=c1&spreadsheetId=${ID}&workspaceId=evil`) })) as { status: number };
    expect(read).toHaveBeenCalledWith({ workspaceId: "wsV", actorId: "uV", connectionId: "c1", spreadsheetId: ID, sheetRange: undefined });
    expect(res.status).toBe(200);
  });
  it("rejects a missing or malformed query before any read", async () => {
    read.mockClear();
    await expect(captured.handler!({ verifiedWorkspaceId: "w", verifiedActorId: "u", request: new Request("https://x/api/owner/sheet-preview?connectionId=c1") })).rejects.toBeTruthy();
    expect(read).not.toHaveBeenCalled();
  });
});
