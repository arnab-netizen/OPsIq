import { describe, it, expect } from "vitest";
import { classifyVerificationIndependence } from "@/domain/owner-finance/verification-independence";

describe("classifyVerificationIndependence", () => {
  it("only INDEPENDENT is independent", () => {
    expect(classifyVerificationIndependence("INDEPENDENT")).toMatchObject({ kind: "INDEPENDENT", independent: true });
  });
  it("SELF_ATTESTED is shown distinctly and never independent", () => {
    const v = classifyVerificationIndependence("SELF_ATTESTED");
    expect(v.independent).toBe(false);
    expect(v.label).toMatch(/self-attested/i);
  });
  it.each([null, undefined, "", "independent", "MACHINE"])("unknown/legacy value %s is never independent", (x) => {
    expect(classifyVerificationIndependence(x as string | null | undefined)).toMatchObject({ kind: "UNKNOWN", independent: false });
  });
});
