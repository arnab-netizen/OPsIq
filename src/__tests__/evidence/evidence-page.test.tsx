// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";

const trackMock = vi.fn();
vi.mock("@vercel/analytics", () => ({ track: (...a: unknown[]) => trackMock(...a) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("next/image", () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }));
vi.mock("@/components/landing/PublicBetaCta", () => ({ PublicBetaCta: () => <button type="button">Request beta access</button>, PublicBetaText: () => null }));

import EvidencePage, { metadata, EVIDENCE_JSON_LD, EVIDENCE_CTA_CLASS } from "@/app/evidence/page";
import { PublicSiteHeader } from "@/components/landing/PublicSiteHeader";
import { PublicSiteFooter } from "@/components/landing/PublicSiteFooter";
import { buildSitemap } from "@/services/public-site/sitemap";
import { filterPublicPageView } from "@/lib/analytics/public-page-analytics";
import { buildEvidenceEventPayload, resetEvidenceEventDedupe } from "@/lib/analytics/evidence-events";
import { PRIMARY_CTA_CLASS } from "@/components/landing/cta-styles";
import { MARKETPLACE_URL, EVIDENCE_DESCRIPTION, EVIDENCE_TITLE, STANDALONE_STATEMENT } from "@/services/public-site/evidence-content";

const DENYLIST = ["certified", "compliant", "soc 2", "tamper-proof", "guarantee", "immutable", "encrypted"];

const CONSENT_KEY = "opsiq_analytics_consent_v1";

beforeEach(() => {
  trackMock.mockClear();
  resetEvidenceEventDedupe();
  window.localStorage.clear();
  window.localStorage.setItem(CONSENT_KEY, "granted");
});
afterEach(() => cleanup());

describe("navigation", () => {
  it("header (desktop and mobile share one responsive nav) includes Evidence pointing to /evidence", () => {
    render(<PublicSiteHeader />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    const link = Array.from(nav.querySelectorAll("a")).find((a) => a.textContent === "Evidence");
    expect(link?.getAttribute("href")).toBe("/evidence");
    expect(link?.getAttribute("aria-current")).toBeNull();
  });

  it("marks the entry aria-current=page on the Evidence page", () => {
    render(<PublicSiteHeader current="evidence" />);
    expect(screen.getByRole("link", { name: "Evidence" }).getAttribute("aria-current")).toBe("page");
  });

  it("footer links to Evidence", () => {
    render(<PublicSiteFooter />);
    expect(screen.getByRole("link", { name: "Evidence" }).getAttribute("href")).toBe("/evidence");
  });

  it("clicking the nav entry sends evidence_nav_click with a fixed location only", () => {
    render(<PublicSiteHeader />);
    fireEvent.click(screen.getByRole("link", { name: "Evidence" }));
    expect(trackMock).toHaveBeenCalledWith("evidence_nav_click", { location: "header" });
  });

  it("does not send events when the visitor stored a denied analytics choice", () => {
    window.localStorage.setItem(CONSENT_KEY, "denied");
    render(<PublicSiteHeader />);
    fireEvent.click(screen.getByRole("link", { name: "Evidence" }));
    expect(trackMock).not.toHaveBeenCalled();
  });
});

describe("consent (opt-in)", () => {
  it("no stored choice => no event (page view, nav click, CTA click)", () => {
    window.localStorage.removeItem(CONSENT_KEY);
    render(<EvidencePage />);
    fireEvent.click(screen.getAllByRole("link", { name: "Evidence" })[0]);
    fireEvent.click(screen.getAllByRole("link", { name: /View on Atlassian Marketplace/ })[0]);
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("denied => no event", () => {
    window.localStorage.setItem(CONSENT_KEY, "denied");
    render(<EvidencePage />);
    fireEvent.click(screen.getAllByRole("link", { name: /View on Atlassian Marketplace/ })[0]);
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("an unrecognised stored value => no event", () => {
    window.localStorage.setItem(CONSENT_KEY, "yes");
    render(<EvidencePage />);
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("granted => events are sent", () => {
    render(<EvidencePage />);
    fireEvent.click(screen.getAllByRole("link", { name: /View on Atlassian Marketplace/ })[0]);
    expect(trackMock).toHaveBeenCalledWith("evidence_page_view");
    expect(trackMock).toHaveBeenCalledWith("evidence_cta_marketplace_click", { location: "hero" });
  });

  it("payloads contain only the fixed event name and location, no PII", () => {
    render(<EvidencePage />);
    fireEvent.click(screen.getAllByRole("link", { name: "Evidence" })[0]);
    fireEvent.click(screen.getAllByRole("link", { name: /View on Atlassian Marketplace/ })[1]);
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
});

describe("footer beta note", () => {
  it("default footer keeps the free beta line", () => {
    render(<PublicSiteFooter />);
    expect(screen.getByText(/Free beta/)).toBeTruthy();
  });

  it("hideBetaNote removes it, and /evidence uses it", () => {
    const { unmount } = render(<PublicSiteFooter hideBetaNote />);
    expect(screen.queryByText(/Free beta/)).toBeNull();
    unmount();
    expect(renderToStaticMarkup(<EvidencePage />)).not.toMatch(/Free beta/);
  });
});

describe("evidence CTA contrast variant", () => {
  it("is scoped to the evidence page; the shared token is unchanged", () => {
    expect(EVIDENCE_CTA_CLASS).toContain("dark:bg-[#2563eb]");
    expect(PRIMARY_CTA_CLASS).not.toContain("dark:");
    const html = renderToStaticMarkup(<EvidencePage />);
    expect(html.match(/dark:bg-\[#2563eb\]/g)?.length).toBe(2);
  });

  it("white on the dark-mode CTA background is >= 4.5:1 (light-mode #1e40af too)", () => {
    const lum = (hex: string) => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (bg: string) => 1.05 / (lum(bg) + 0.05);
    expect(ratio("#3b82f6")).toBeLessThan(4.5);
    for (const bg of ["#2563eb", "#1d4ed8", "#1e40af"]) expect(ratio(bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("/evidence page", () => {
  it("renders landmarks, one h1 and ordered headings", () => {
    const { container } = render(<EvidencePage />);
    expect(screen.getByRole("main")).toBeTruthy();
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Audit evidence made simple.");
    const levels = Array.from(container.querySelectorAll("h1,h2,h3")).map((h) => Number(h.tagName[1]));
    for (let i = 1; i < levels.length; i++) expect(levels[i] - levels[i - 1]).toBeLessThanOrEqual(1);
    expect(screen.queryByText(/validation in progress/i)).toBeNull();
    expect(screen.getAllByText(/may still show the earlier name/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/being updated in place/).length).toBeGreaterThan(0);
  });

  it("primary CTA href is exact and opens safely; click sends the marketplace event", () => {
    render(<EvidencePage />);
    const ctas = screen.getAllByRole("link", { name: /View on Atlassian Marketplace/ });
    expect(ctas.length).toBeGreaterThanOrEqual(1);
    for (const a of ctas) {
      expect(a.getAttribute("href")).toBe("https://marketplace.atlassian.com/apps/3096130889/firsttry-audit-evidence-for-jira");
      expect(a.getAttribute("rel")).toContain("noopener");
    }
    fireEvent.click(ctas[0]);
    expect(trackMock).toHaveBeenCalledWith("evidence_cta_marketplace_click", { location: "hero" });
  });

  it("sends evidence_page_view once on mount", () => {
    render(<EvidencePage />);
    expect(trackMock).toHaveBeenCalledWith("evidence_page_view");
    expect(trackMock.mock.calls.filter((c) => c[0] === "evidence_page_view")).toHaveLength(1);
  });

  it("contains no forbidden claim words", () => {
    const text = (renderToStaticMarkup(<EvidencePage />).replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ") + JSON.stringify(metadata)).toLowerCase();
    for (const word of DENYLIST) expect(text, word).not.toContain(word);
  });

  it("contains no mailto link and no email address", () => {
    const html = renderToStaticMarkup(<EvidencePage />);
    expect(html).not.toMatch(/mailto:/i);
    expect(html).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  });

  it("documentation is plain 'being set up' text: no link, no unverified host", () => {
    const html = renderToStaticMarkup(<EvidencePage />);
    expect(html).toContain("Documentation is being set up.");
    expect(html).not.toMatch(/github\.io|firsttry-solutions/i);
    expect(html).not.toMatch(/evidence\.opsiq\.solutions/i);
    const docs = html.slice(html.indexOf('id="docs"'), html.indexOf('id="faq"'));
    expect(docs).not.toMatch(/<a /);
  });

  it("uses FirstTry Evidence branding and never the old OpsIQ Evidence name or the dropped host", () => {
    const html = renderToStaticMarkup(<EvidencePage />);
    const text = (html.replace(/<[^>]+>/g, " ") + JSON.stringify(metadata) + JSON.stringify(EVIDENCE_JSON_LD)).toLowerCase();
    for (const banned of ["opsiq evidence", "evidence.opsiq.solutions"]) expect(text, banned).not.toContain(banned);
    expect(text).toContain("firsttry evidence");
    expect(screen_text(html)).toContain("Audit evidence made simple.");
  });

  it("states plainly that it is standalone and needs no OpsIQ account; no other mention of an OpsIQ account or subscription", () => {
    const html = renderToStaticMarkup(<EvidencePage />);
    const text = html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");
    expect(text).toContain(STANDALONE_STATEMENT);
    expect(STANDALONE_STATEMENT).toMatch(/standalone/);
    expect(STANDALONE_STATEMENT).toMatch(/not an OpsIQ module/);
    expect(STANDALONE_STATEMENT).toMatch(/do not need an OpsIQ account or subscription/);
    // Remove every negated statement; nothing may remain that implies an OpsIQ account or subscription is needed.
    const rest = text.replace(/you do not need an OpsIQ account or subscription to use it/gi, "");
    expect(rest).not.toMatch(/opsiq (account|subscription|login|plan|sign-?up)/i);
  });

  it("does not present the app as an OpsIQ module or promise a subscription", () => {
    const text = renderToStaticMarkup(<EvidencePage />).replace(/<[^>]+>/g, " ").toLowerCase();
    expect(text).not.toMatch(/(is|as) an opsiq (module|add-?on)/);
  });
});

describe("no unreleased functionality is advertised", () => {
  const BANNED = [/permission[\s-]*impact/i, /not yet released/i, /unreleased/i, /validation in progress/i, /mocked data/i];
  const visible = () => renderToStaticMarkup(<EvidencePage />);

  it("rendered page text, markup, JSON-LD and metadata contain no unreleased-feature wording", () => {
    const html = visible();
    const jsonLd = JSON.stringify(EVIDENCE_JSON_LD);
    const meta = JSON.stringify(metadata);
    for (const re of BANNED) {
      expect(html, String(re)).not.toMatch(re);
      expect(screen_text(html), String(re)).not.toMatch(re);
      expect(jsonLd, String(re)).not.toMatch(re);
      expect(meta, String(re)).not.toMatch(re);
    }
    expect(EVIDENCE_DESCRIPTION).not.toMatch(/permission[\s-]*impact|not yet released/i);
  });

  it("has no unreleased section, anchor or Permission Impact FAQ entry", () => {
    const html = visible();
    expect(html).not.toContain('id="unreleased"');
    expect(html).not.toMatch(/permission-impact/i);
    expect(screen_text(html)).not.toMatch(/Is Permission Impact available/i);
  });

  it("the sitemap entry carries no unreleased-feature wording", () => {
    expect(JSON.stringify(buildSitemap([]))).not.toMatch(/permission[\s-]*impact|not yet released/i);
  });

  it("retained content is still present", () => {
    const text = screen_text(visible()).replace(/&#x27;|&#39;/g, "'");
    expect(text).toContain("Audit evidence made simple.");
    expect(text).toContain("FirstTry Evidence");
    expect(EVIDENCE_TITLE).toBe("FirstTry Evidence \u2013 Audit Evidence for Jira");
    expect(text).toContain(STANDALONE_STATEMENT);
    expect(text).toContain("View on Atlassian Marketplace");
    expect(text).toContain("evidence snapshots with content digests");
    render(<PublicSiteHeader />);
    expect(screen.getByRole("link", { name: "Evidence" }).getAttribute("href")).toBe("/evidence");
  });
});

function screen_text(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

describe("SEO", () => {
  it("has a short title, description and the canonical URL", () => {
    expect(String(metadata.title).length).toBeLessThanOrEqual(60);
    expect(metadata.description).toBeTruthy();
    expect(String(metadata.description).length).toBeLessThanOrEqual(160);
    expect(metadata.description).toBe(EVIDENCE_DESCRIPTION);
    expect(String(metadata.title)).toBe("FirstTry Evidence \u2013 Audit Evidence for Jira");
    expect(metadata.title).toBe(EVIDENCE_TITLE);
    expect(String(metadata.description)).toContain("Audit evidence made simple.");
    expect(metadata.alternates?.canonical).toBe("https://opsiq.solutions/evidence");
    expect(metadata.openGraph?.url).toBe("https://opsiq.solutions/evidence");
    expect(metadata.twitter).toBeTruthy();
  });

  it("OG and Twitter image alt is page-specific, and the image file is unchanged", () => {
    const og = (metadata.openGraph?.images as { url: string; alt: string }[])[0];
    expect(og.url).toBe("/og-image.png");
    expect(og.alt).toMatch(/FirstTry Evidence/);
    expect(og.alt.length).toBeGreaterThan(20);
    const tw = (metadata.twitter?.images as { url: string; alt: string }[])[0];
    expect(tw).toEqual({ url: "/og-image.png", alt: og.alt });
  });

  it("JSON-LD is WebPage + Organization with no ratings or offers", () => {
    const types = EVIDENCE_JSON_LD["@graph"].map((n) => n["@type"]);
    expect(types).toEqual(["Organization", "WebPage"]);
    const s = JSON.stringify(EVIDENCE_JSON_LD);
    expect(s).not.toMatch(/aggregateRating|offers|review|ratingValue|price|SoftwareApplication/i);
    expect(s).toContain("FirstTry Evidence");
  });

  it("sitemap lists /evidence", () => {
    expect(buildSitemap([]).map((e) => e.url)).toContain("https://opsiq.solutions/evidence");
  });

  it("page views for /evidence are counted by the public-page analytics allowlist", () => {
    expect(filterPublicPageView({ url: "https://opsiq.solutions/evidence?x=1" })?.url).toBe("https://opsiq.solutions/evidence");
  });
});

describe("evidence event payloads", () => {
  it("only allowlisted names and locations pass", () => {
    expect(buildEvidenceEventPayload("evidence_page_view")).toEqual({ name: "evidence_page_view" });
    expect(buildEvidenceEventPayload("evidence_nav_click", "header")?.props).toEqual({ location: "header" });
    expect(buildEvidenceEventPayload("evidence_nav_click", "a@b.com")).toBeNull();
    expect(buildEvidenceEventPayload("other_event", "header")).toBeNull();
  });

  it("MARKETPLACE_URL constant is the exact listing", () => {
    expect(MARKETPLACE_URL).toBe("https://marketplace.atlassian.com/apps/3096130889/firsttry-audit-evidence-for-jira");
  });
});
