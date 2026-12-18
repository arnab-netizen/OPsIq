/**
 * GET /api/auth/beta-status: root cause of the 300 s timeout was an unbounded shared-pool read. The route now uses the
 * bounded public read; when the mode cannot be read it answers an explicit, uncached 503 unknown state (never a mode).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const getMode = vi.fn();
vi.mock("@/services/beta/public-presentation.service", () => ({ getPublicAdmissionMode: (...a: unknown[]) => getMode(...a) }));

import { GET } from "@/app/api/auth/beta-status/route";

beforeEach(() => getMode.mockReset());

describe("GET /api/auth/beta-status", () => {
  it.each([
    ["OPEN_BETA", true],
    ["INVITE_ONLY", true],
    ["WAITLIST", false],
    ["CLOSED", false],
  ])("%s answers enabled=%s, uncached", async (mode, enabled) => {
    getMode.mockResolvedValue(mode);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ enabled, admissionMode: mode });
  });

  it.each([null, undefined, "", "open_beta", "bogus"])("unreadable or invalid mode %j answers 503 unknown, never a mode", async (v) => {
    getMode.mockResolvedValue(v);
    const res = await GET();
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(await res.json()).toEqual({ enabled: null, admissionMode: null });
  });
});
