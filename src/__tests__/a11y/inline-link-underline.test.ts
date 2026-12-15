/**
 * Regression guard for axe `link-in-text-block` (WCAG 1.4.1): inline links inside prose on
 * public pages must be underlined at rest, never colour-only with a hover-only underline.
 * Root cause: `className="text-[var(--primary-text)] hover:underline"` on in-paragraph links.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FILES = [
  "src/app/terms/page.tsx",
  "src/app/privacy/page.tsx",
  "src/app/beta/page.tsx",
  "src/app/signup/page.tsx",
  "src/app/refund-policy/page.tsx",
  "src/components/landing/LandingPage.tsx",
];

describe("public pages: inline prose links are underlined at rest", () => {
  for (const f of FILES) {
    it(`${f} has no colour-only hover-underline prose link`, () => {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      expect(src).not.toMatch(/className="text-\[var\(--primary-text\)\] hover:underline"/);
      expect(src).not.toMatch(/const LINK = "text-\[var\(--primary-text\)\] hover:underline"/);
    });
  }
});
