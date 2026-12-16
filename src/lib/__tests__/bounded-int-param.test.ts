import { describe, it, expect } from "vitest";
import { boundedIntParam } from "../bounded-int-param";

const o = { fallback: 50, min: 1, max: 100 };

describe("boundedIntParam", () => {
  it("uses the fallback for missing or non-numeric input (never NaN)", () => {
    for (const raw of [null, undefined, "", "abc", "1.5", "1e3", "NaN", "Infinity", "12abc"]) {
      expect(boundedIntParam(raw, o)).toBe(50);
    }
  });
  it("clamps to [min, max] including negatives and zero", () => {
    expect(boundedIntParam("-5", o)).toBe(1);
    expect(boundedIntParam("0", o)).toBe(1);
    expect(boundedIntParam("101", o)).toBe(100);
    expect(boundedIntParam("99999999999999999999", o)).toBe(50);
  });
  it("passes valid in-range integers through", () => {
    expect(boundedIntParam("25", o)).toBe(25);
    expect(boundedIntParam(" 7 ", o)).toBe(7);
  });
  it("allows a zero minimum for offsets", () => {
    expect(boundedIntParam("-3", { fallback: 0, min: 0, max: 10 })).toBe(0);
  });
});
