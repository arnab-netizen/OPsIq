/** GET /api/agent/owner/[resource]: bearer-only, workspace from the token, uniform error mapping, GET is the only verb. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { UnauthorizedError, ForbiddenError, NotFoundError, BadRequestError } from "@/infra/errors";

const svc = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn() }));
vi.mock("@/services/owner-mode/owner-read-token.service", () => ({ authenticateOwnerReadToken: svc.auth, readAgentResource: svc.read }));
vi.mock("@/infra/rate-limit", async () => {
  const actual = await vi.importActual<typeof import("@/infra/rate-limit")>("@/infra/rate-limit");
  return { ...actual, requirePgRateLimit: vi.fn(async () => undefined) };
});

import * as route from "@/app/api/agent/owner/[resource]/route";
import { NextRequest } from "next/server";

const req = (url: string, auth?: string) => new NextRequest(url, { headers: auth ? { authorization: auth } : {} });
const ctx = (resource: string) => ({ params: Promise.resolve({ resource }) });
beforeEach(() => { svc.auth.mockReset(); svc.read.mockReset(); });

describe("agent read route", () => {
  it("exposes GET only (no write verbs)", () => {
    expect(Object.keys(route).filter((k) => ["POST", "PUT", "PATCH", "DELETE"].includes(k))).toEqual([]);
  });
  it("passes the header to authentication and reads with the token's principal, never request-supplied identity", async () => {
    svc.auth.mockResolvedValue({ tokenId: "t", workspaceId: "wsTok", actorId: "u", scopes: ["alerts"] });
    svc.read.mockResolvedValue({ alerts: [] });
    const res = await route.GET(req("https://x/api/agent/owner/alerts?workspaceId=evil", "Bearer orp_abc"), ctx("alerts"));
    expect(svc.auth).toHaveBeenCalledWith("Bearer orp_abc");
    expect(svc.read.mock.calls[0][0]).toMatchObject({ workspaceId: "wsTok" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
  it.each([
    [new UnauthorizedError("x"), 401],
    [new ForbiddenError("x"), 403],
    [new NotFoundError("A", "b"), 404],
    [new BadRequestError("x"), 400],
  ])("maps %s to %i with a generic body", async (err, status) => {
    svc.auth.mockRejectedValue(err);
    const res = await route.GET(req("https://x/api/agent/owner/alerts"), ctx("alerts"));
    expect(res.status).toBe(status);
    expect(JSON.stringify(await res.json())).not.toMatch(/stack|prisma|SELECT/i);
  });
});
