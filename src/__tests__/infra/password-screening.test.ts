import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { screenPassword } from "@/infra/password-screening";
import { PASSWORD_MIN_LENGTH, passwordSchema } from "@/lib/validation";

const sha1 = (p: string) => createHash("sha1").update(p).digest("hex").toUpperCase();
const rangeFor = (hits: Record<string, number>) => (async (url: string) => {
  const prefix = url.split("/").pop()!;
  const body = Object.entries(hits).filter(([p]) => sha1(p).startsWith(prefix)).map(([p, c]) => `${sha1(p).slice(5)}:${c}`).concat("0000000000000000000000000000000000A:0").join("\r\n");
  return new Response(body, { status: 200 });
}) as unknown as typeof fetch;

describe("password policy and screening", () => {
  beforeEach(() => { delete process.env.PASSWORD_BREACH_CHECK; });
  afterEach(() => { process.env.PASSWORD_BREACH_CHECK = "off"; });
  it("requires 15+ characters (NIST single-factor floor)", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(15);
    expect(passwordSchema.safeParse("a".repeat(14)).success).toBe(false);
    expect(passwordSchema.safeParse("correct horse battery").success).toBe(true);
  });
  it("rejects contextual / trivial values offline", async () => {
    expect(await screenPassword("aaaaaaaaaaaaaaaa")).toMatchObject({ ok: false, reason: "common" });
    expect(await screenPassword("abcabcabcabcabcabc")).toMatchObject({ ok: false, reason: "common" });
    expect(await screenPassword("passwordpassword1!")).toMatchObject({ ok: false, reason: "common" });
    expect(await screenPassword("opsiqopsiq2026!!", {}, rangeFor({}))).toMatchObject({ ok: false, reason: "contextual" });
    expect(await screenPassword("jane.doe-2026-ok", { email: "jane.doe@example.com" }, rangeFor({}))).toMatchObject({ ok: false, reason: "contextual" });
  });
  it("rejects a breached password via k-anonymity and sends only a 5-char hash prefix", async () => {
    const seen: string[] = [];
    const f = rangeFor({ "Tr0ub4dor&3-horse-staple": 4242 });
    const spy = (async (u: string, i?: RequestInit) => { seen.push(u); return (f as unknown as (u: string, i?: RequestInit) => Promise<Response>)(u, i); }) as unknown as typeof fetch;
    expect(await screenPassword("Tr0ub4dor&3-horse-staple", {}, spy)).toEqual({ ok: false, reason: "breached" });
    expect(seen[0]).toMatch(/\/range\/[0-9A-F]{5}$/);
    expect(seen[0]).not.toContain("Tr0ub4dor");
    expect(await screenPassword("a long unbreached passphrase 83", {}, spy)).toEqual({ ok: true, breachCheck: "clean" });
  });
  it("fails open (reported unchecked) on outage and can be disabled", async () => {
    const down = (async () => { throw new Error("net"); }) as unknown as typeof fetch;
    expect(await screenPassword("a long unbreached passphrase 83", {}, down)).toEqual({ ok: true, breachCheck: "unchecked" });
    process.env.PASSWORD_BREACH_CHECK = "off";
    expect(await screenPassword("a long unbreached passphrase 83", {}, down)).toEqual({ ok: true, breachCheck: "disabled" });
  });
});
