import { describe, it, expect } from "vitest";
import { rateLimitClientKey } from "@/lib/client-address";

const h = (o: Record<string, string>) => new Headers(o);

describe("rateLimitClientKey", () => {
  it("prefers the platform address over a caller-supplied x-forwarded-for", () => {
    expect(rateLimitClientKey(h({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "1.2.3.4" }))).toBe("203.0.113.9");
    expect(rateLimitClientKey(h({ "x-vercel-forwarded-for": "203.0.113.7, 10.0.0.1", "x-forwarded-for": "1.2.3.4" }))).toBe("203.0.113.7");
  });
  it("uses the shared unknown bucket in production when only x-forwarded-for is present", () => {
    const prev = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = "production";
    try {
      expect(rateLimitClientKey(h({ "x-forwarded-for": "1.2.3.4" }))).toBe("unknown");
    } finally {
      (process.env as Record<string, string>).NODE_ENV = prev as string;
    }
  });
  it("outside production falls back to the first forwarded entry, then unknown", () => {
    expect(rateLimitClientKey(h({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }))).toBe("1.2.3.4");
    expect(rateLimitClientKey(h({}))).toBe("unknown");
  });
});
