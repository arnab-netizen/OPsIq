/**
 * Regression guard for axe `link-in-text-block` (WCAG 1.4.1): inline links inside prose on
 * public pages must be underlined at rest, never colour-only with a hover-only underline.
 * Root cause: `className="text-[var(--primary-text)] hover:underline"` on in-paragraph links.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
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

describe("public legal pages: notice text on bg-muted uses the accessible muted token", () => {
  for (const f of ["terms", "privacy", "beta", "refund-policy"]) {
    it(`src/app/${f}/page.tsx notice meets contrast (no text-muted-foreground on bg-muted)`, () => {
      const src = readFileSync(join(process.cwd(), `src/app/${f}/page.tsx`), "utf8");
      expect(src).not.toMatch(/bg-muted p-3 text-xs text-muted-foreground/);
    });
  }
});

describe("firsttry-evidence resources: inline prose links are underlined at rest", () => {
  it("lines with prose links do not rely on hover-only underline", () => {
    const src = readFileSync(join(process.cwd(), "src/app/firsttry-evidence/resources/page.tsx"), "utf8");
    expect(src).not.toMatch(/text-primary underline-offset-2 hover:underline">Open the synthetic demo/);
    expect(src).not.toMatch(/className="underline-offset-2 hover:underline"/);
  });
});

describe("error banners on tinted destructive backgrounds use accessible text tokens (color-contrast)", () => {
  it("no source line pairs bg-destructive/5 with the raw text-destructive colour", () => {
    const out = execSync(`grep -rn "bg-destructive/5" src --include=*.tsx || true`, { cwd: process.cwd(), encoding: "utf8", maxBuffer: 10_000_000 });
    const bad = out
      .split("\n")
      .filter((l) => l && !l.includes("__tests__") && /(^|[^-\w])text-destructive([^-\w\/]|$)/.test(l));
    expect(bad).toEqual([]);
  });
  it("ErrorState message text uses the accessible muted token", () => {
    const src = readFileSync(join(process.cwd(), "src/ui/primitives/states.tsx"), "utf8");
    const errorState = src.slice(src.indexOf("export function ErrorState"));
    expect(errorState).toContain("text-[var(--muted-foreground-accessible)]");
  });
});
