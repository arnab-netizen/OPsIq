// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
  getImageProps: ({ src, alt }: { src: string; alt: string }) => ({ props: { src, alt } }),
}));

import { resetPublicAdmissionModeCache } from "@/lib/public-admission-client";
import { buildCanonicalOnlyMetadata, buildPublicPageMetadata } from "@/lib/public-page-metadata";
import { metadata as aboutMeta } from "@/app/about/page";
import { metadata as pricingMeta } from "@/app/pricing/page";
import { metadata as refundMeta } from "@/app/refund-policy/page";
import { metadata as privacyMeta } from "@/app/privacy/page";
import { metadata as termsMeta } from "@/app/terms/page";
import { metadata as betaMeta } from "@/app/beta/page";
import { metadata as signupMeta } from "@/app/signup/layout";
import { metadata as loginMeta } from "@/app/login/layout";
import PricingPage from "@/app/pricing/page";
import PrivacyPage from "@/app/privacy/page";
import SignupPage from "@/app/signup/page";
import LoginPage from "@/app/login/page";
import { AgencyResultInvitation } from "@/app/agency/AgencyResultInvitation";
import { PublicLegalLinks } from "@/components/legal/PublicLegalLinks";
import { AVAILABILITY_LEGEND } from "@/domain/website/capability-availability";
import { DEMO_STEPS } from "@/domain/website/product-demo";
import { isClarityEligiblePath } from "@/lib/analytics/clarity-policy";
import { isPublicAnalyticsPath } from "@/lib/analytics/public-page-analytics";

vi.mock("@/hooks/useOperatorMutation", () => ({
  useOperatorMutation: () => ({ mutate: vi.fn(), isError: false, error: null, isLoading: false }),
}));

const ROOT = join(__dirname, "../../..");
afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetPublicAdmissionModeCache(); });

type Meta = { alternates?: { canonical?: unknown }; openGraph?: { url?: unknown; title?: unknown }; robots?: unknown };

describe("R2.2 metadata: canonical on the official domain, Open Graph on indexable pages, robots untouched", () => {
  const indexable: [string, Meta, string][] = [
    ["/about", aboutMeta, "/about"], ["/pricing", pricingMeta, "/pricing"], ["/refund-policy", refundMeta, "/refund-policy"],
    ["/privacy", privacyMeta, "/privacy"], ["/terms", termsMeta, "/terms"], ["/beta", betaMeta, "/beta"], ["/signup", signupMeta, "/signup"],
  ];
  it.each(indexable)("%s has a self-referencing canonical and Open Graph", (_n, meta, path) => {
    expect(meta.alternates?.canonical).toBe(`https://opsiq.solutions${path}`);
    expect(meta.openGraph?.url).toBe(`https://opsiq.solutions${path}`);
    expect(meta.openGraph?.title).toBeTruthy();
    expect(meta.robots).toBeUndefined();
  });
  it("login gets a canonical only (still noindex via the X-Robots-Tag header, not made indexable)", () => {
    expect((loginMeta as Meta).alternates?.canonical).toBe("https://opsiq.solutions/login");
    expect((loginMeta as Meta).openGraph).toBeUndefined();
    expect((loginMeta as Meta).robots).toBeUndefined();
    expect(readFileSync(join(ROOT, "next.config.ts"), "utf8")).toMatch(/\(login\|forgot-password/);
  });
  it("helpers reject non-root-relative paths", () => {
    expect(() => buildPublicPageMetadata({ path: "pricing", title: "t", description: "d" })).toThrow();
    expect(buildCanonicalOnlyMetadata({ path: "/login", title: "t" }).alternates?.canonical).toBe("https://opsiq.solutions/login");
  });
});

describe("R2.2 legal links on signup and login", () => {
  it("renders Terms, Privacy and Beta notice as plain anchors in the server HTML (no JavaScript needed)", () => {
    for (const el of [<SignupPage key="s" />, <LoginPage key="l" />]) {
      const html = renderToStaticMarkup(el);
      for (const href of ["/terms", "/privacy", "/beta"]) expect(html).toContain(`href="${href}"`);
      expect(html).toContain('aria-label="Legal documents"');
    }
  });
  it("signup keeps its existing acceptance wording and adds no consent control", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const { container } = render(<SignupPage />);
    expect(container.textContent).toMatch(/accept the Terms, Privacy notice and Beta notice after confirming your email/);
    expect(container.querySelectorAll('input[type="checkbox"]').length).toBe(0);
  });
  it("legal links are keyboard reachable and have a 44px target", () => {
    const { container } = render(<PublicLegalLinks />);
    const links = [...container.querySelectorAll("a")];
    expect(links).toHaveLength(3);
    for (const a of links) { expect(a.getAttribute("tabindex")).toBeNull(); expect(a.className).toMatch(/min-h-11/); }
  });
});

const MODES: [string, RegExp][] = [
  ["OPEN_BETA", /Start free/], ["INVITE_ONLY", /Request beta access/], ["WAITLIST", /Request beta access/],
  ["CLOSED", /Registration closed/],
];

describe("R2.2 pricing page", () => {
  it("states the approved positioning and does not imply payment or invent price/dates", () => {
    const html = renderToStaticMarkup(<PricingPage />);
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("OpsIQ is currently available as a free beta. No credit card is required. Paid subscriptions are not yet available.");
    expect(text).toMatch(/planned paid offering\. It has not launched/);
    expect(text).toMatch(/subject to the Preview limitations/);
    expect(text).toMatch(/once paid subscriptions become available/);
    expect(text).not.toMatch(/[$€£₹]\s?\d|US\$|\d+\s?(USD|INR|EUR)/);
    expect(html).not.toMatch(/href="\/billing"|href="\/pay"|checkout\.paddle|buy\.paddle/);
    expect(html).toContain('data-testid="pricing-cta"');
  });
  it("initial HTML carries the mode-neutral link to /beta (works without JavaScript)", () => {
    expect(renderToStaticMarkup(<PricingPage />)).toMatch(/data-testid="check-beta-access-cta"[^>]*>Check beta access|href="\/beta"[^>]*data-testid="check-beta-access-cta"/);
  });
  it.each(MODES)("hydrated CTA for %s", async (mode, label) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ admissionMode: mode }), { status: 200 })));
    const { container } = render(<PricingPage />);
    await waitFor(() => expect(container.querySelector('[data-testid="pricing-cta"]')?.textContent).toMatch(label));
    if (mode === "OPEN_BETA") expect(container.querySelector('[data-testid="start-free-cta"]')?.getAttribute("href")).toBe("/signup");
  });
  it.each([["failed request", () => Promise.reject(new Error("net"))], ["HTTP error", async () => new Response("{}", { status: 500 })], ["invalid mode", async () => new Response(JSON.stringify({ admissionMode: "x" }), { status: 200 })]])(
    "falls back to the neutral link on %s",
    async (_n, impl) => {
      vi.stubGlobal("fetch", vi.fn(impl));
      const { container } = render(<PricingPage />);
      await waitFor(() => expect(container.querySelector('[data-testid="check-beta-access-cta"]')?.getAttribute("href")).toBe("/beta"));
    },
  );
  it("a slow (never-resolving) response keeps the neutral link", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const { container } = render(<PricingPage />);
    expect(container.querySelector('[data-testid="check-beta-access-cta"]')?.textContent).toBe("Check beta access");
  });
});

describe("R2.2 agency result invitation matches the CTA it sits above", () => {
  const cases: [string | null, RegExp, RegExp][] = [
    ["OPEN_BETA", /start free below/, /Start free/],
    ["INVITE_ONLY", /request beta access below/, /Request beta access/],
    ["WAITLIST", /request a place on the waitlist below/, /Request beta access/],
    ["CLOSED", /read about beta access below/, /Registration closed/],
    [null, /check beta access below/, /Check beta access/],
  ];
  it.each(cases)("%s", async (mode, sentence, label) => {
    vi.stubGlobal("fetch", vi.fn(async () => (mode ? new Response(JSON.stringify({ admissionMode: mode }), { status: 200 }) : Promise.reject(new Error("x")))));
    const { container } = render(<AgencyResultInvitation />);
    await waitFor(() => expect(container.textContent).toMatch(sentence));
    expect(container.textContent).toMatch(label);
    expect(container.textContent).not.toMatch(/ask for beta access below/);
  });
});

describe("R2.2 resource articles: acquisition goes through the standard CTA only", () => {
  const dir = join(ROOT, "content/resources");
  it("no article body links to /signup or hand-rolls a registration link; /beta appears only as the informational notice link", () => {
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".md"))) {
      const body = readFileSync(join(dir, f), "utf8");
      expect(body, f).not.toMatch(/\]\(\/signup|href="\/signup|\]\(\/login/);
      for (const m of body.matchAll(/\[([^\]]+)\]\(\/beta\)/g)) expect(m[1], f).toMatch(/beta (page|notice)/i);
    }
  });
});

describe("R2.2 availability labels and demonstration coverage", () => {
  it("legend defines the four public labels", () => {
    expect(AVAILABILITY_LEGEND.map((l) => l.label)).toEqual(["Available today", "Preview in the beta", "Partially demonstrated", "In development"]);
  });
  it("a partial step explains what is not shown; shown steps never carry a partial note", () => {
    for (const s of DEMO_STEPS) {
      if (s.demonstration === "partial") expect(s.partialNote?.length, s.id).toBeGreaterThan(40);
      else expect(s.partialNote, s.id).toBeUndefined();
    }
    expect(DEMO_STEPS.filter((s) => s.demonstration === "partial").map((s) => s.number)).toEqual([5, 7]);
  });
});

describe("R2.2 privacy notice matches the implemented analytics policy", () => {
  const text = renderToStaticMarkup(<PrivacyPage />).replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ");
  it("Clarity: the notice lists only pages the policy actually allows, and says tools/agency/demo/pricing are excluded", () => {
    for (const p of ["/", "/about", "/beta", "/privacy", "/terms", "/resources"]) expect(isClarityEligiblePath(p), p).toBe(true);
    for (const p of ["/tools/profit-margin-calculator", "/agency", "/demo", "/pricing", "/signup", "/login"]) expect(isClarityEligiblePath(p), p).toBe(false);
    expect(text).not.toMatch(/Terms, Resources and the free tools/);
    expect(text).toMatch(/nor on the free calculators, the agency diagnostic, the product walkthrough or Pricing/);
  });
  it("Vercel page views: every counted page class is disclosed, and query handling is described as a fixed label list", () => {
    for (const p of ["/pricing", "/demo", "/signup", "/login", "/agency", "/firsttry-evidence"]) expect(isPublicAnalyticsPath(p), p).toBe(true);
    expect(text).toMatch(/also covers Pricing, the product walkthrough, the evidence page, and the sign-up and sign-in pages/);
    expect(text).toMatch(/only utm_source, utm_medium and utm_campaign are kept, and only when the value is one of a fixed list of labels/);
  });
  it("beta-request attribution is not described as consent-gated (BetaAccessCta uses acquisition-attribution, which has no consent check); sign-up attribution is", () => {
    expect(text).toMatch(/plus how you found OpsIQ:/);
    expect(text).not.toMatch(/only if you have chosen .?Allow analytics.? \(see below\), how you found/);
    expect(text).toMatch(/this does not depend on the analytics choice described below/);
    expect(text).toMatch(/if you create an account and have chosen .?Allow analytics.?, the sign-up form also sends the first and most recent campaign tags your browser saved \(in local storage, until you withdraw that choice\)/);
    const acq = readFileSync(join(ROOT, "src/lib/attribution/acquisition-attribution.ts"), "utf8");
    const store = readFileSync(join(ROOT, "src/lib/attribution/attribution-store.ts"), "utf8");
    expect(acq).not.toMatch(/readConsent|CONSENT_STORAGE_KEY|parseAnalyticsConsent/);
    expect(acq.includes("sessionStorage")).toBe(true);
    expect(store).toMatch(/readConsent\(win\.localStorage\) !== "granted"/);
  });
  it("anonymous button counts disclose the raw-IP rate-limit key and the 7-day threshold without guaranteeing deletion time", () => {
    expect(text).toMatch(/Anonymous button counts/);
    expect(text).toMatch(/your IP address is used as a temporary rate-limit key in our database, separate from the count/);
    expect(text).toMatch(/not updated for more than 7 days \(the configured threshold\)/);
    expect(text).toMatch(/deletion is not guaranteed at exactly 7 days/);
    expect(readFileSync(join(ROOT, "src/app/api/product-events/route.ts"), "utf8")).toMatch(/`product-events:\$\{platformClientAddress\(request\)\}`/);
    expect(readFileSync(join(ROOT, "src/services/production/safety-config.ts"), "utf8")).toMatch(/RATE_LIMIT_BUCKET_TTL_DAYS \|\| "7"/);
  });
});

describe("R2.2 agency diagnostic: result receives focus (reproduced: result was below the fold with focus left on the button)", () => {
  it("moves focus to the result heading on a valid submit and again on a re-run; invalid input keeps the alert and does not steal focus", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const { AgencyDiagnosticClient } = await import("@/app/agency/AgencyDiagnosticClient");
    const { container, getByRole } = render(<AgencyDiagnosticClient />);
    const submit = getByRole("button", { name: "Find my first priority" });
    submit.focus();
    submit.click();
    await waitFor(() => expect(document.activeElement?.id).toBe("priority-heading"));
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
    (submit as HTMLButtonElement).focus();
    submit.click();
    await waitFor(() => expect(document.activeElement?.id).toBe("priority-heading"));
    const first = container.querySelector('input[type="number"]') as HTMLInputElement;
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.change(first, { target: { value: "" } });
    submit.focus();
    submit.click();
    await waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
    expect(document.activeElement).toBe(submit);
  });
});
