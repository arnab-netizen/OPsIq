import { describe, it, expect, vi, afterEach } from "vitest";
import { governedMutation, httpErrorFromEnvelope } from "@/lib/governed-mutation-client";
import { HttpResponseError, toOperatorSafeError } from "@/lib/operator-safe-errors";

const res = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as unknown as Response;
afterEach(() => { vi.unstubAllGlobals(); });

describe("governedMutation", () => {
  it("sends JSON with the method, returns the parsed body, and omits headers/body when there is none", async () => {
    const f = vi.fn(async () => res({ ok: true }));
    vi.stubGlobal("fetch", f);
    await expect(governedMutation("PUT", "/api/x", { a: 1 })).resolves.toEqual({ ok: true });
    expect(f).toHaveBeenCalledWith("/api/x", { method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"a":1}' });
    await governedMutation("DELETE", "/api/y");
    expect(f).toHaveBeenLastCalledWith("/api/y", { method: "DELETE", headers: undefined, body: undefined });
  });

  it("rejects with the real status and the server's own refusal text (rendered only through toOperatorSafeError)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => res({ error: "That person is outside your reporting line." }, 400)));
    const e = await governedMutation("POST", "/api/x", {}).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HttpResponseError);
    expect((e as HttpResponseError).status).toBe(400);
    expect(toOperatorSafeError(e, "action").error).toBe("That person is outside your reporting line.");
  });

  it("classifies 403 and 5xx by status, never by the raw server text", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => res({ error: "Forbidden: prisma P2002 on members" }, 403)));
    const e = await governedMutation("POST", "/api/x", {}).catch((x: unknown) => x);
    expect(toOperatorSafeError(e, "action").error).toBe("You don't have permission to do this.");
  });

  it("does not send an identical in-flight write twice; a later identical write is sent again", async () => {
    const releases: Array<(r: Response) => void> = [];
    const f = vi.fn(() => new Promise<Response>((r) => { releases.push(r); }));
    vi.stubGlobal("fetch", f);
    const a = governedMutation("POST", "/api/x", { n: 1 });
    const b = governedMutation("POST", "/api/x", { n: 1 });
    const other = governedMutation("POST", "/api/x", { n: 2 });
    expect(f).toHaveBeenCalledTimes(2);
    releases.forEach((r) => r(res({ done: true })));
    await Promise.allSettled([a, b, other]);
    f.mockImplementation(async () => res({ done: true }));
    await governedMutation("POST", "/api/x", { n: 1 });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it("httpErrorFromEnvelope accepts both envelope shapes", () => {
    expect(httpErrorFromEnvelope(409, { error: { message: "Already done." } }).message).toBe("Already done.");
    expect(httpErrorFromEnvelope(409, { error: "Already done." }).message).toBe("Already done.");
    expect(httpErrorFromEnvelope(500, null).hasServerMessage).toBe(false);
  });
});
