import { describe, it, expect } from "vitest";
import { existsSync } from "fs";
import { join } from "path";
import { resourceNextStep } from "@/services/resources/resource-next-step";

describe("resource next step (free calculator, no sign-up)", () => {
  it("links only to calculators that exist, and gives nothing for articles without a matching tool", () => {
    for (const slug of ["agency-utilization-rate-denominator", "effective-hourly-rate-by-client", "hours-logged-vs-hours-scoped-overservicing", "revenue-up-profit-down", "which-agency-number-to-fix-first"]) {
      const step = resourceNextStep(slug);
      expect(step, slug).not.toBeNull();
      expect(existsSync(join(process.cwd(), "src/app", `${step!.href}/page.tsx`)), step!.href).toBe(true);
      expect(existsSync(join(process.cwd(), "content/resources", `${slug}.md`)), slug).toBe(true);
    }
    expect(resourceNextStep("profitable-but-short-on-cash")).toBeNull();
    expect(resourceNextStep("nope")).toBeNull();
  });
});
