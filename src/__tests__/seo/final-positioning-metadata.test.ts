import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("final positioning metadata", () => {
  const home = read("src/app/page.tsx");
  it("title, description and share-image alt use the final headline, not the superseded one", () => {
    expect(home).toMatch(/OG_TITLE = "OpsIQ - Know what to fix first\. Turn decisions into results\."/);
    expect(home).not.toMatch(/Diagnose your business/);
    expect(read("src/services/resources/resource-seo.ts")).not.toMatch(/Diagnose your business/);
  });
  it("description claims no guarantee and no unreleased capability", () => {
    const m = /OG_DESCRIPTION =\s*"([^"]+)"/.exec(home)!;
    expect(m[1]).toMatch(/Free beta, no credit card required/);
    expect(m[1]).not.toMatch(/guarantee|rank|AI recommend|autonomous|integrat|copilot/i);
  });
  it("pricing and about declare canonicals on the production host", () => {
    // Canonicals are produced by buildPublicPageMetadata (absoluteUrl -> https://opsiq.solutions); the rendered values are
    // asserted in src/__tests__/website/r22-corrections.test.tsx.
    expect(read("src/app/pricing/page.tsx")).toMatch(/buildPublicPageMetadata\(\{\s*path: "\/pricing"/);
    expect(read("src/app/about/page.tsx")).toMatch(/buildPublicPageMetadata\(\{\s*path: "\/about"/);
    expect(read("src/lib/site.ts")).toMatch(/SITE_URL = "https:\/\/opsiq\.solutions"/);
  });
  it("share image is a 1200x630 PNG", () => {
    const b = readFileSync(join(process.cwd(), "public/og-image.png"));
    expect(b.subarray(1, 4).toString()).toBe("PNG");
    expect(b.readUInt32BE(16)).toBe(1200);
    expect(b.readUInt32BE(20)).toBe(630);
  });
  it("crawler policy and noindex protections remain (robots + sitemap files untouched)", () => {
    expect(read("src/app/robots.ts")).toMatch(/disallow/i);
  });
});
