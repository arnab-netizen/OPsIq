/**
 * Website protection manifest. A later core release that is merged over the website must fail CI here, not
 * silently drop one of the protections this release added. Each assertion names the protection it guards.
 * It reads source and public assets only; it changes no behaviour.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PUBLIC_ADMISSION_MODES, presentationForAdmissionMode, resolvePublicAdmissionKind } from "@/domain/beta/public-presentation";
import { PUBLIC_ADMISSION_FETCH_TIMEOUT_MS } from "@/lib/public-admission-client";
import { PUBLIC_ADMISSION_READ_WORST_CASE_MS } from "@/services/beta/public-presentation.service";
import { buildSitemap } from "@/services/public-site/sitemap";

const ROOT = join(__dirname, "../../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("website protections (do not remove without an owner decision)", () => {
  it("keeps five distinct admission presentations and never defaults an unreadable status to invite-only", () => {
    const states = new Set<string>();
    for (const m of [...PUBLIC_ADMISSION_MODES, null]) {
      const p = presentationForAdmissionMode(m);
      states.add(JSON.stringify([p.kind, p.primaryCtaLabel, p.heroBadge, p.supportingCopy]));
    }
    expect(states.size).toBe(5);
    expect(presentationForAdmissionMode(null).kind).toBe("UNRESOLVED");
    expect(resolvePublicAdmissionKind(undefined)).toBe("UNRESOLVED");
    expect(read("src/app/page.tsx")).not.toMatch(/admissionMode=\{[^}]*INVITE_ONLY/);
  });

  it("keeps the bounded public admission read: 4 s client abort, 15 s server worst case, uncached 503 when unreadable", () => {
    expect(PUBLIC_ADMISSION_FETCH_TIMEOUT_MS).toBe(4000);
    expect(PUBLIC_ADMISSION_READ_WORST_CASE_MS).toBeLessThanOrEqual(15_000);
    const route = read("src/app/api/auth/beta-status/route.ts");
    expect(route).toMatch(/503/);
    expect(route).toMatch(/Retry-After/);
  });

  it("keeps the real-screen walkthrough, its honesty labels and its sitemap entry", () => {
    expect(existsSync(join(ROOT, "src/app/demo/page.tsx"))).toBe(true);
    expect(read("src/app/demo/page.tsx")).toMatch(/Fictional data/);
    expect(buildSitemap([]).map((e) => new URL(e.url).pathname)).toContain("/demo");
    expect(read("src/components/landing/PublicSiteHeader.tsx")).toMatch(/href="\/demo"/);
  });

  it("keeps the hero screenshot fast: high fetch priority, phone crop, intrinsic dimensions", () => {
    const landing = read("src/components/landing/LandingPage.tsx");
    expect(landing).toMatch(/fetchPriority: "high"/);
    expect(landing).toMatch(/opsiq-owner-priority-demo-mobile-crop\.png/);
    expect(existsSync(join(ROOT, "public/marketing/opsiq-owner-priority-demo-mobile-crop.png"))).toBe(true);
    expect(landing).toMatch(/lg:h-\[520px\]/);
  });

  it("keeps the accessible dark-mode primary button on public CTAs (no white-on-#3b82f6)", () => {
    for (const f of ["src/components/landing/cta-styles.ts", "src/components/landing/LandingPage.tsx", "src/components/landing/PublicSiteHeader.tsx", "src/app/agency/AgencyDiagnosticClient.tsx", "src/app/signup/page.tsx", "src/app/login/page.tsx"]) {
      expect(read(f), f).toMatch(/dark:bg-blue-700/);
    }
    for (const f of ["src/app/beta/page.tsx", "src/app/terms/page.tsx", "src/app/privacy/page.tsx", "src/app/refund-policy/page.tsx"]) {
      expect(read(f), f).toMatch(/underline underline-offset-2/);
    }
  });

  it("keeps metadata and the social image", () => {
    expect(existsSync(join(ROOT, "public/og-image.png"))).toBe(true);
    expect(read("src/app/page.tsx")).toMatch(/Know what to fix first/);
    expect(read("src/app/about/page.tsx")).toMatch(/buildPublicPageMetadata/);
    expect(read("src/app/pricing/page.tsx")).toMatch(/buildPublicPageMetadata/);
    expect(read("src/lib/public-page-metadata.ts")).toMatch(/canonical/);
  });

  it("keeps the no-JavaScript /beta next step (email first, no loop)", () => {
    expect(read("src/app/beta/page.tsx")).toMatch(/email works without it|needs JavaScript/);
  });
});
