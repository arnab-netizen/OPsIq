// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const trackMock = vi.fn();
vi.mock("@vercel/analytics", () => ({ track: (...a: unknown[]) => trackMock(...a) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("next/image", () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }));
vi.mock("@/components/landing/PublicBetaCta", () => ({ PublicBetaCta: () => <button type="button">Request beta access</button>, PublicBetaText: () => null }));

import FirstTryEvidencePage, { metadata, EVIDENCE_JSON_LD } from "@/app/firsttry-evidence/page";
import FirstTryEvidenceLayout from "@/app/firsttry-evidence/layout";
import { PublicSiteHeader } from "@/components/landing/PublicSiteHeader";
import { PublicSiteFooter } from "@/components/landing/PublicSiteFooter";
import { buildSitemap } from "@/services/public-site/sitemap";
import { filterPublicPageView } from "@/lib/analytics/public-page-analytics";
import { isAttributionEligiblePath } from "@/components/analytics/AttributionCapture";
import { FIRSTTRY_CONSENT_STORAGE_KEY, resetFirstTryConsentMemory } from "@/lib/analytics/firsttry-consent";
import { buildEvidenceEventPayload, resetEvidenceEventDedupe } from "@/lib/analytics/evidence-events";
import nextConfig from "../../../next.config";
import {
  MARKETPLACE_URL,
  EVIDENCE_DESCRIPTION,
  EVIDENCE_TITLE,
  EVIDENCE_PATH,
  LEGACY_EVIDENCE_PATH,
  STANDALONE_STATEMENT,
  HOSTING_NOTE,
} from "@/services/public-site/evidence-content";

const DENYLIST = ["certified", "compliant", "soc 2", "tamper-proof", "guarantee", "immutable", "encrypted"];
const OPSIQ_KEY = "opsiq_analytics_consent_v1";
const PRODUCT_KEY = FIRSTTRY_CONSENT_STORAGE_KEY;

function Product() {
  return (
    <FirstTryEvidenceLayout>
      <FirstTryEvidencePage />
    </FirstTryEvidenceLayout>
  );
}
const markup = () => renderToStaticMarkup(<Product />);
const textOf = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");

beforeEach(() => {
  trackMock.mockClear();
  resetEvidenceEventDedupe();
  resetFirstTryConsentMemory();
  window.localStorage.clear();
  window.localStorage.setItem(OPSIQ_KEY, "granted");
});
afterEach(() => cleanup());

describe("OpsIQ navigation: FirstTry Evidence is a separate product area", () => {
  it("shows the full product name and descriptor in its own 'Other products' landmark, not in the OpsIQ primary navigation", () => {
    render(<PublicSiteHeader />);
    const primary = screen.getByRole("navigation", { name: "Primary" });
    expect(within(primary).queryByText(/evidence/i)).toBeNull();
    const products = screen.getByRole("navigation", { name: "Other products" });
    const link = within(products).getByRole("link", { name: /FirstTry Evidence/ });
    expect(link.getAttribute("href")).toBe("/firsttry-evidence");
    expect(link.textContent).toContain("FirstTry Evidence");
    expect(link.textContent).toContain("Audit evidence for Jira");
    expect(within(products).getByText("Other products")).toBeTruthy();
    // No bare "Evidence" label anywhere in the header.
    expect(screen.queryByRole("link", { name: "Evidence" })).toBeNull();
  });

  it("the product area is visually separated: a divider on desktop and a full-width row on mobile", () => {
    render(<PublicSiteHeader />);
    const cls = screen.getByRole("navigation", { name: "Other products" }).className;
    expect(cls).toContain("sm:border-l");
    expect(cls).toContain("basis-full");
    expect(cls).toContain("border-t");
  });

  it("existing OpsIQ navigation is unchanged (calculators, sign in, beta access)", () => {
    render(<PublicSiteHeader />);
    const primary = within(screen.getByRole("navigation", { name: "Primary" }));
    expect(primary.getByRole("link", { name: "Calculators" }).getAttribute("href")).toBe("/tools");
    expect(primary.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/login");
    expect(primary.getByRole("button", { name: "Request beta access" })).toBeTruthy();
  });

  it("the footer lists it separately under 'Other products', not among the OpsIQ links", () => {
    render(<PublicSiteFooter />);
    const nav = screen.getByRole("navigation", { name: "Resources, legal, and support" });
    expect(within(nav).queryByText(/evidence/i)).toBeNull();
    const link = screen.getByRole("link", { name: "FirstTry Evidence" });
    expect(link.getAttribute("href")).toBe("/firsttry-evidence");
    expect(link.closest("nav")).toBeNull();
    expect(screen.getByText(/Other products:/)).toBeTruthy();
  });

  it("clicking the product link sends evidence_nav_click with a fixed location only", () => {
    render(<PublicSiteHeader />);
    fireEvent.click(screen.getByRole("link", { name: /FirstTry Evidence/ }));
    expect(trackMock).toHaveBeenCalledWith("evidence_nav_click", { location: "header" });
  });

  it("does not send events when the visitor stored a denied analytics choice", () => {
    window.localStorage.setItem(OPSIQ_KEY, "denied");
    render(<PublicSiteHeader />);
    fireEvent.click(screen.getByRole("link", { name: /FirstTry Evidence/ }));
    expect(trackMock).not.toHaveBeenCalled();
  });
});

describe("independent product layout", () => {
  it("has its own wordmark, header, navigation and footer", () => {
    render(<Product />);
    expect(screen.getAllByText("FirstTry Evidence").length).toBeGreaterThanOrEqual(2);
    const header = screen.getByRole("banner");
    expect(within(header).getByRole("link", { name: /FirstTry Evidence, audit evidence for Jira/i }).getAttribute("href")).toBe("/firsttry-evidence");
    const nav = within(screen.getByRole("navigation", { name: "FirstTry Evidence" }));
    for (const label of ["Overview", "How it works", "Documentation", "Trust Center", "Support"]) expect(nav.getByRole("link", { name: label })).toBeTruthy();
    expect(nav.getByRole("link", { name: /Atlassian Marketplace/ }).getAttribute("href")).toBe(MARKETPLACE_URL);
    expect(screen.getByRole("contentinfo")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "FirstTry Evidence footer" })).toBeTruthy();
  });

  it("does not show the OpsIQ logo, calculators, sign-in, sign-up or beta access", () => {
    render(<Product />);
    expect(screen.queryByRole("img", { name: /OpsIQ/i })).toBeNull();
    const html = markup();
    expect(html).not.toMatch(/opsiq-logo/);
    for (const href of ['href="/tools"', 'href="/login"', 'href="/signup"', 'href="/beta"']) expect(html, href).not.toContain(href);
    const t = textOf(html);
    expect(t).not.toMatch(/Calculators|Sign in|Sign up|Request beta access/i);
  });

  it("offers a discreet 'Back to OpsIQ' link and a concise hosting statement without claiming a legal entity", () => {
    render(<Product />);
    const backs = screen.getAllByRole("link", { name: /Back to OpsIQ/ });
    expect(backs.length).toBeGreaterThanOrEqual(1);
    for (const a of backs) expect(a.getAttribute("href")).toBe("/");
    const footerText = screen.getByRole("contentinfo").textContent ?? "";
    expect(footerText).toContain(HOSTING_NOTE);
    expect(footerText).not.toMatch(/\b(inc|llc|ltd|limited|gmbh|corporation|incorporated)\b\.?/i);
  });

  it("product navigation has no dead links: every in-page target exists, unavailable ones say so", () => {
    const html = markup();
    const targets = Array.from(html.matchAll(/href="#([^"]+)"/g)).map((m) => m[1]).filter((id) => id !== "main");
    expect(targets.length).toBeGreaterThan(0);
    for (const id of targets) expect(html, `#${id}`).toContain(`id="${id}"`);
    expect(textOf(html)).toContain("Documentation is being set up.");
  });

  it("has a skip link, one main landmark and one h1 with ordered headings", () => {
    const { container } = render(<Product />);
    expect(screen.getByRole("link", { name: "Skip to content" }).getAttribute("href")).toBe("#main");
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Audit evidence made simple.");
    const levels = Array.from(container.querySelectorAll("h1,h2,h3")).map((h) => Number(h.tagName[1]));
    for (let i = 1; i < levels.length; i++) expect(levels[i] - levels[i - 1]).toBeLessThanOrEqual(1);
  });

  it("every product navigation link is a plain anchor and the touch targets are at least 44px (min-h-11)", () => {
    render(<Product />);
    for (const name of ["FirstTry Evidence", "FirstTry Evidence footer"]) {
      for (const a of within(screen.getByRole("navigation", { name })).getAllByRole("link")) expect(a.className, a.textContent ?? "").toContain("min-h-11");
    }
  });
});

describe("technical independence", () => {
  it("the product layout and page import nothing from OpsIQ authentication, billing, beta, onboarding or database code", () => {
    const files = [
      "src/app/firsttry-evidence/layout.tsx",
      "src/app/firsttry-evidence/page.tsx",
      "src/components/firsttry-evidence/FirstTryHeader.tsx",
      "src/components/firsttry-evidence/FirstTryFooter.tsx",
      "src/components/firsttry-evidence/FirstTryTracking.tsx",
      "src/components/firsttry-evidence/FirstTryWordmark.tsx",
    ];
    for (const f of files) {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      const imports = Array.from(src.matchAll(/from\s+"([^"]+)"/g)).map((m) => m[1]);
      for (const i of imports) {
        expect(i, `${f} -> ${i}`).not.toMatch(/auth|session|prisma|@\/server|@\/infra|billing|subscription|beta|onboarding|PublicSiteHeader|PublicSiteFooter|PublicBetaCta|PublicLink|landing\/(?!cta-styles)/i);
      }
      expect(src, f).not.toMatch(/fetch\(|useSession|getServerSession|cookies\(|headers\(/);
    }
  });

  it("the page is static (no dynamic rendering switches)", () => {
    const src = readFileSync(join(process.cwd(), "src/app/firsttry-evidence/page.tsx"), "utf8");
    expect(src).not.toMatch(/export const dynamic|revalidate|"use server"/);
  });

  it("is excluded from OpsIQ acquisition attribution", () => {
    expect(isAttributionEligiblePath("/firsttry-evidence")).toBe(false);
    expect(isAttributionEligiblePath("/tools")).toBe(true);
  });
});

describe("consent (opt-in) for the product page", () => {
  const cta = () => screen.getAllByRole("link", { name: /View on Atlassian Marketplace/ })[0];
  const grantProduct = () => window.localStorage.setItem(PRODUCT_KEY, "granted");

  it("first-time direct visitor: no stored choice => no event, nothing stored, and the preferences control is available", () => {
    window.localStorage.clear();
    render(<Product />);
    fireEvent.click(cta());
    expect(trackMock).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(PRODUCT_KEY)).toBeNull();
    expect(screen.getByRole("button", { name: "Analytics preferences" })).toBeTruthy();
  });

  it("visitor from OpsIQ who allowed OpsIQ analytics: that choice does NOT enable measurement on the product page", () => {
    window.localStorage.setItem(OPSIQ_KEY, "granted");
    render(<Product />);
    fireEvent.click(cta());
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("an OpsIQ choice still governs the OpsIQ-side product link only", () => {
    window.localStorage.setItem(OPSIQ_KEY, "granted");
    render(<PublicSiteHeader />);
    fireEvent.click(screen.getByRole("link", { name: /FirstTry Evidence/ }));
    expect(trackMock).toHaveBeenCalledWith("evidence_nav_click", { location: "header" });
    cleanup();
    trackMock.mockClear();
    window.localStorage.clear();
    window.localStorage.setItem(PRODUCT_KEY, "granted");
    render(<PublicSiteHeader />);
    fireEvent.click(screen.getByRole("link", { name: /FirstTry Evidence/ }));
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("accepting on the product page: stores only the word granted, sends the page view once, then CTA clicks with a fixed location", () => {
    window.localStorage.removeItem(OPSIQ_KEY);
    render(<Product />);
    fireEvent.click(screen.getByRole("button", { name: "Analytics preferences" }));
    expect(screen.getByText(/nothing is measured until you choose/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(window.localStorage.getItem(PRODUCT_KEY)).toBe("granted");
    expect(window.localStorage.getItem(OPSIQ_KEY)).toBeNull(); // choosing on the product page never writes an OpsIQ choice
    expect(trackMock.mock.calls.filter((c) => c[0] === "evidence_page_view")).toHaveLength(1);
    fireEvent.click(cta());
    expect(trackMock).toHaveBeenCalledWith("evidence_cta_marketplace_click", { location: "hero" });
  });

  it("denying: no event, and the choice is stored as denied", () => {
    render(<Product />);
    fireEvent.click(screen.getByRole("button", { name: "Analytics preferences" }));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    fireEvent.click(cta());
    expect(window.localStorage.getItem(PRODUCT_KEY)).toBe("denied");
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("withdrawing after allowing stops all further events", () => {
    grantProduct();
    render(<Product />);
    fireEvent.click(cta());
    expect(trackMock).toHaveBeenCalledWith("evidence_cta_marketplace_click", { location: "hero" });
    trackMock.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Analytics preferences" }));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    fireEvent.click(cta());
    expect(window.localStorage.getItem(PRODUCT_KEY)).toBe("denied");
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("returning visitor with a stored grant: page view and clicks are sent; with a stored denial or an unrecognised value: nothing", () => {
    grantProduct();
    render(<Product />);
    expect(trackMock).toHaveBeenCalledWith("evidence_page_view");
    cleanup();
    trackMock.mockClear();
    resetEvidenceEventDedupe();
    for (const v of ["denied", "yes", ""]) {
      window.localStorage.setItem(PRODUCT_KEY, v);
      render(<Product />);
      fireEvent.click(cta());
      cleanup();
    }
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("payloads contain only the fixed event name and location, no PII or URLs", () => {
    grantProduct();
    render(<Product />);
    fireEvent.click(screen.getAllByRole("link", { name: /Atlassian Marketplace/ })[0]);
    fireEvent.click(screen.getAllByRole("link", { name: /Atlassian Marketplace/ }).at(-1)!);
    expect(trackMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    for (const [name, props] of trackMock.mock.calls) {
      expect(["evidence_page_view", "evidence_cta_marketplace_click", "evidence_nav_click"]).toContain(name);
      if (props !== undefined) {
        expect(Object.keys(props)).toEqual(["location"]);
        expect(["header", "hero", "lower", "footer"]).toContain(props.location);
      }
      expect(JSON.stringify([name, props])).not.toMatch(/@|https?:|mailto/i);
    }
  });

  it("the product consent key is separate from the OpsIQ key, and the product page loads no third-party script or consent banner of OpsIQ", () => {
    expect(PRODUCT_KEY).not.toBe(OPSIQ_KEY);
    const html = markup();
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/clarity|paddle|googletagmanager/i);
  });
});

describe("page content", () => {
  it("CTA href is exact and opens safely", () => {
    render(<Product />);
    const ctas = screen.getAllByRole("link", { name: /View on Atlassian Marketplace/ });
    expect(ctas.length).toBeGreaterThanOrEqual(2);
    for (const a of ctas) {
      expect(a.getAttribute("href")).toBe(MARKETPLACE_URL);
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toContain("noopener");
    }
  });

  it("states the OpsIQ-account point once and concisely", () => {
    const t = textOf(markup());
    expect(STANDALONE_STATEMENT).toBe("No OpsIQ account or subscription is required.");
    expect(t.split(STANDALONE_STATEMENT).length - 1).toBe(1);
    expect(t.replace(STANDALONE_STATEMENT, "")).not.toMatch(/opsiq (account|subscription|login|plan|sign-?up)/i);
    expect(t).not.toMatch(/not an opsiq module/i);
  });

  it("uses only the full FirstTry Evidence name and never the old OpsIQ Evidence name or the dropped host", () => {
    const t = (textOf(markup()) + JSON.stringify(metadata) + JSON.stringify(EVIDENCE_JSON_LD)).toLowerCase();
    for (const banned of ["opsiq evidence", "evidence.opsiq.solutions", "firsttry.run", "firsttry inc"]) expect(t, banned).not.toContain(banned);
    expect(t).toContain("firsttry evidence");
  });

  it("contains no forbidden claim words, no mailto and no email address", () => {
    const html = markup();
    const t = (textOf(html) + JSON.stringify(metadata)).toLowerCase();
    for (const w of DENYLIST) expect(t, w).not.toContain(w);
    expect(html).not.toMatch(/mailto:/i);
    expect(html).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  });

  it("documentation and support are accurate: documentation is 'being set up', support goes through the Marketplace listing", () => {
    const html = markup();
    const docs = html.slice(html.indexOf('id="documentation"'), html.indexOf('id="support"'));
    expect(docs).toContain("Documentation is being set up.");
    expect(docs).not.toMatch(/<a /);
    expect(html).not.toMatch(/github\.io|firsttry-solutions/i);
    const support = html.slice(html.indexOf('id="support"'), html.indexOf('id="faq"') === -1 ? undefined : html.indexOf("Frequently asked"));
    expect(support).toContain(MARKETPLACE_URL);
  });

  it("no unreleased functionality is advertised (Permission Impact stays removed)", () => {
    const html = markup();
    const all = [html, textOf(html), JSON.stringify(EVIDENCE_JSON_LD), JSON.stringify(metadata), JSON.stringify(buildSitemap([]))];
    for (const re of [/permission[\s-]*impact/i, /not yet released/i, /unreleased/i, /validation in progress/i, /mocked data/i]) {
      for (const s of all) expect(s, String(re)).not.toMatch(re);
    }
  });

  it("retained verified content is present", () => {
    const t = textOf(markup());
    expect(t).toContain("Audit evidence made simple.");
    expect(t).toContain("Audit evidence for Jira");
    expect(t).toContain("evidence snapshots with content digests");
    expect(t).toContain("How it works");
  });
});

describe("URL architecture, SEO and analytics", () => {
  it("canonical, Open Graph and Twitter metadata point to /firsttry-evidence", () => {
    expect(EVIDENCE_PATH).toBe("/firsttry-evidence");
    expect(String(metadata.title).length).toBeLessThanOrEqual(60);
    expect(metadata.title).toBe(EVIDENCE_TITLE);
    expect(metadata.description).toBe(EVIDENCE_DESCRIPTION);
    expect(String(metadata.description).length).toBeLessThanOrEqual(160);
    expect(metadata.alternates?.canonical).toBe("https://opsiq.solutions/firsttry-evidence");
    expect(metadata.openGraph?.url).toBe("https://opsiq.solutions/firsttry-evidence");
    expect((metadata.openGraph as { siteName?: string }).siteName).toBe("FirstTry Evidence");
    expect(metadata.twitter).toBeTruthy();
  });

  it("uses the product's own social image files, not the OpsIQ site card", () => {
    const og = readFileSync(join(process.cwd(), "src/app/firsttry-evidence/opengraph-image.tsx"), "utf8");
    const tw = readFileSync(join(process.cwd(), "src/app/firsttry-evidence/twitter-image.tsx"), "utf8");
    for (const src of [og, tw]) {
      expect(src).toContain("FirstTry Evidence");
      expect(src).not.toMatch(/opsiq|og-image\.png/i);
    }
    expect(JSON.stringify(metadata)).not.toMatch(/og-image\.png/);
    expect((metadata.openGraph as { images?: unknown }).images).toBeUndefined();
  });

  it("JSON-LD is a WebPage about the product with no organization, ratings or offers", () => {
    expect(EVIDENCE_JSON_LD["@graph"].map((n) => n["@type"])).toEqual(["WebPage"]);
    const s = JSON.stringify(EVIDENCE_JSON_LD);
    expect(s).not.toMatch(/aggregateRating|offers|review|ratingValue|price|SoftwareApplication|OpsIQ|Organization/);
    expect(s).toContain("https://opsiq.solutions/firsttry-evidence");
  });

  it("the sitemap lists /firsttry-evidence once and never the legacy /evidence", () => {
    const urls = buildSitemap([]).map((e) => e.url);
    expect(urls.filter((u) => u === "https://opsiq.solutions/firsttry-evidence")).toHaveLength(1);
    expect(urls).not.toContain("https://opsiq.solutions/evidence");
  });

  it("legacy /evidence permanently redirects to /firsttry-evidence", async () => {
    expect(LEGACY_EVIDENCE_PATH).toBe("/evidence");
    const redirects = await nextConfig.redirects!();
    const r = redirects.filter((x) => x.source === "/evidence");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ destination: "/firsttry-evidence", permanent: true });
    // The legacy page no longer exists, so nothing can serve it besides the redirect.
    expect(() => readFileSync(join(process.cwd(), "src/app/evidence/page.tsx"))).toThrow();
  });

  it("page views for the new path are counted by the analytics allowlist; the legacy path is not", () => {
    expect(filterPublicPageView({ url: "https://opsiq.solutions/firsttry-evidence?x=1&utm_source=a" })?.url).toBe("https://opsiq.solutions/firsttry-evidence?utm_source=a");
    expect(filterPublicPageView({ url: "https://opsiq.solutions/evidence" })).toBeNull();
  });

  it("event payloads: only allowlisted names and locations pass", () => {
    expect(buildEvidenceEventPayload("evidence_page_view")).toEqual({ name: "evidence_page_view" });
    expect(buildEvidenceEventPayload("evidence_nav_click", "header")?.props).toEqual({ location: "header" });
    expect(buildEvidenceEventPayload("evidence_nav_click", "a@b.com")).toBeNull();
    expect(buildEvidenceEventPayload("other_event", "header")).toBeNull();
  });
});

describe("product stylesheet", () => {
  it("is scoped to the product wrapper and white-on-primary meets 4.5:1", () => {
    const css = readFileSync(join(process.cwd(), "src/app/firsttry-evidence/firsttry-evidence.css"), "utf8");
    const selectors = Array.from(css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{/g)).map((m) => m[1].trim()).filter((sel) => !sel.startsWith("@media"));
    expect(selectors.length).toBeGreaterThan(0);
    for (const sel of selectors) expect(sel).toBe('[data-product="firsttry-evidence"]');
    const lum = (hex: string) => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    expect(ratio("#ffffff", "#0f766e")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#0f766e", "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#5eead4", "#0f172a")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#5eead4", "#1e293b")).toBeGreaterThanOrEqual(4.5);
  });
});
