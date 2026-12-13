import { describe, it, expect } from "vitest";
import { privilegedMfaVerdict as v } from "@/services/auth/privileged-mfa-policy";

const base = { role: "admin", activeMemberCount: 3, factors: { totp: false, passkey: false }, enterprisePhishingResistant: false, enforce: true };
describe("privileged MFA policy", () => {
  it("non-privileged roles are unaffected", () => expect(v({ ...base, role: "submitter" })).toBe("ok"));
  it("solo owner is advised, never forced", () => expect(v({ ...base, role: "owner", activeMemberCount: 1 })).toBe("advise"));
  it("team admin without a factor must enrol only when enforcement is on", () => {
    expect(v(base)).toBe("enrollment_required");
    expect(v({ ...base, enforce: false })).toBe("advise");
  });
  it("any factor satisfies the baseline", () => expect(v({ ...base, factors: { totp: true, passkey: false } })).toBe("ok"));
  it("enterprise policy needs a passkey; TOTP alone is not enough", () => {
    expect(v({ ...base, enterprisePhishingResistant: true, factors: { totp: true, passkey: false } })).toBe("phishing_resistant_required");
    expect(v({ ...base, enterprisePhishingResistant: true, factors: { totp: false, passkey: true } })).toBe("ok");
  });
});
