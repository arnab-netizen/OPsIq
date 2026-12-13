import { describe, it, expect } from "vitest";
import { privilegedMfaVerdict as v } from "@/services/auth/privileged-mfa-policy";

const base = { role: "admin", elevated: true, factors: { totp: false, passkey: false }, sessionAssured: false, sessionPhishingResistant: false, enterprisePhishingResistant: false, enforce: true };
describe("privileged MFA policy", () => {
  it("non-privileged roles and non-elevated (solo, no authority) owners are unaffected", () => {
    expect(v({ ...base, role: "submitter" })).toBe("ok");
    expect(v({ ...base, role: "owner", elevated: false })).toBe("ok");
  });
  it("elevated privileged member without a factor must enrol only when enforcement is on", () => {
    expect(v(base)).toBe("enrollment_required");
    expect(v({ ...base, enforce: false })).toBe("advise");
  });
  it("enrollment is not assurance: an enrolled but unassured session must step up", () => {
    expect(v({ ...base, factors: { totp: true, passkey: false } })).toBe("step_up_required");
    expect(v({ ...base, factors: { totp: true, passkey: false }, sessionAssured: true })).toBe("ok");
  });
  it("enterprise policy needs a passkey enrolled; TOTP alone is not enough", () => {
    expect(v({ ...base, enterprisePhishingResistant: true, factors: { totp: true, passkey: false }, sessionAssured: true })).toBe("phishing_resistant_required");
    expect(v({ ...base, enterprisePhishingResistant: true, factors: { totp: false, passkey: true }, sessionAssured: true })).toBe("phishing_resistant_required"); // enrolled passkey but this session was assured by TOTP
    expect(v({ ...base, enterprisePhishingResistant: true, factors: { totp: true, passkey: true }, sessionAssured: true, sessionPhishingResistant: true })).toBe("ok");
  });
});
