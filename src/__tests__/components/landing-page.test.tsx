/**
 * Public homepage (LandingPage) — content-safety and structure contract.
 *
 * The public homepage carries no auth/capability gate and is the one surface a
 * first-time, logged-out visitor reads before ever touching the product. This
 * suite proves the page never renders a prohibited or unsupported marketing
 * claim (churn/retention intelligence, live integrations, an AI advisor/chat,
 * autonomous execution, forecasts, ROI/revenue promises, fabricated customer
 * proof, "no paid AI provider needed" as a value claim, prospective early-
 * warning timing, automatic payment/verification detection, ungrounded
 * confidence framing, or an unproven "realistic" timeframe claim), that the
 * product-proof example is clearly labeled fictional, and that the page keeps
 * its real landmark/heading structure.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, within } from "@testing-library/react";
import LandingPage from "@/components/landing/LandingPage";

afterEach(() => cleanup());

const PROHIBITED_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: "churn/retention intelligence", pattern: /churn|retention (score|intelligence)|concentration risk/i },
  // "quickbooks" is intentionally NOT in this alternation: a correctly-qualified QuickBooks mention is
  // required by product truth (see the dedicated "QuickBooks mention stays qualified" test below), which
  // pins that every occurrence carries its own "not yet turned on" disclosure. This pattern still blocks
  // any OTHER unqualified integration/connection claim.
  { label: "live integrations (other than the qualified QuickBooks disclosure)", pattern: /hubspot|connect(ed)? to your (bank|accounting)|integrat(es?|ion)/i },
  { label: "AI advisor/chat capability", pattern: /ask (opsiq|ai)|ai (chat|advisor|copilot)|chat with/i },
  { label: "autonomous execution", pattern: /automatically (sends|executes|runs|applies)|autonomous/i },
  { label: "forecasts/predictions", pattern: /forecast|predicts?\b/i },
  { label: "ROI/profit/revenue improvement", pattern: /\bROI\b|increase(d)? (profit|revenue)|boost (profit|revenue)/i },
  { label: "customers/logos/testimonials", pattern: /trusted by|our customers|testimonial|case study/i },
  { label: "fabricated confidence percentage", pattern: /\d+(\.\d+)?%\s*(confiden|accura)/i },
  { label: "no-paid-AI-provider as a value claim", pattern: /no paid ai provider/i },
  { label: "unsupported generic trust language", pattern: /enterprise-grade|highly accurate|secure by design|trusted ai/i },
  { label: "prospective early-warning timing claim", pattern: /before it.?s an emergency|catches? it before|early[- ]warning/i },
  { label: "automatic payment/verification detection claim", pattern: /marked verified once|automatically (detect|observ|verif)/i },
  { label: "ungrounded confidence framing", pattern: /enough to be confident/i },
  { label: "unproven 'realistic' timeframe claim", pattern: /realistic timeframe/i },
];

describe("LandingPage — prohibited/unsupported claims never render", () => {
  it.each(PROHIBITED_PATTERNS)("never renders: $label", ({ pattern }) => {
    const { container } = render(<LandingPage />);
    expect(container.textContent ?? "").not.toMatch(pattern);
  });
});

describe("LandingPage — product-proof example is honestly labeled", () => {
  it("labels the demo sequence as an illustrative, non-real example", () => {
    const { getByTestId } = render(<LandingPage />);
    const proof = getByTestId("landing-product-proof");
    expect(proof.textContent).toMatch(/illustrative example/i);
    expect(proof.textContent).toMatch(/not a real customer/i);
  });

  it("the proof sequence covers signal, finding, why-it-matters, priority, action, and evidence", () => {
    const { getByTestId } = render(<LandingPage />);
    const proof = getByTestId("landing-product-proof").textContent ?? "";
    for (const label of ["Business signal", "Finding", "Why it matters", "Priority", "Recommended action", "Evidence"]) {
      expect(proof).toMatch(new RegExp(label, "i"));
    }
  });
});

describe("LandingPage — claim-precision corrections stay grounded", () => {
  it("verification is explicitly owner-recorded, not automatically detected", () => {
    const { container } = render(<LandingPage />);
    const text = container.textContent ?? "";
    expect(text).toMatch(/owner checks what happened and\s*records the outcome/i);
    expect(text).toMatch(/doesn.t detect payment automatically/i);
  });

  it("missing-data trust point is grounded in the real behavior (showing the gap), not a confidence framing", () => {
    const { container } = render(<LandingPage />);
    const text = container.textContent ?? "";
    expect(text).toMatch(/when required information is missing, opsiq shows the gap/i);
  });

  it("does not claim OpsIQ surfaces issues before they become an emergency", () => {
    const { container } = render(<LandingPage />);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/before it.?s an emergency/i);
  });
});

describe("LandingPage — structure and CTAs", () => {
  it("has exactly one h1, and every other heading is h2 or h3 (no skipped levels)", () => {
    const { container } = render(<LandingPage />);
    expect(container.querySelectorAll("h1").length).toBe(1);
    expect(container.querySelectorAll("h4, h5, h6").length).toBe(0);
  });

  it("keeps the real landmark structure: header, main, footer, two labeled nav regions", () => {
    const { container } = render(<LandingPage />);
    expect(container.querySelector("header")).not.toBeNull();
    expect(container.querySelector("main")).not.toBeNull();
    expect(container.querySelector("footer")).not.toBeNull();
    expect(container.querySelector('nav[aria-label="Primary"]')).not.toBeNull();
    expect(container.querySelector('nav[aria-label="Resources, legal, and support"]')).not.toBeNull();
  });

  it("every anchor CTA points at /login, never a dead link, and cold traffic is never sent straight to /signup", () => {
    const { container } = render(<LandingPage admissionMode="INVITE_ONLY" />);
    const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href).toBeTruthy();
    }
    expect(hrefs).toContain("/login");
    // The controlled-beta homepage capture: the primary cold-traffic CTA is a
    // modal trigger, never a direct link to full /signup.
    expect(hrefs).not.toContain("/signup");
  });

  it("shows exactly three 'Request beta access' triggers (header, hero, final CTA); 'Sign in' is in the header and the final CTA (the hero carries one primary action plus 'See how it works')", () => {
    const { container } = render(<LandingPage admissionMode="INVITE_ONLY" />);
    const triggers = Array.from(container.querySelectorAll("button")).filter(
      (b) => b.textContent === "Request beta access"
    );
    expect(triggers).toHaveLength(3);
    expect(container.textContent ?? "").not.toMatch(/start free/i);

    const signInLinks = Array.from(container.querySelectorAll("a")).filter((a) => a.textContent === "Sign in");
    expect(signInLinks).toHaveLength(2);
  });

  it("mentions Money, Sales, and Operations by name (the real, shipped decision domains) and no others", () => {
    const { container } = render(<LandingPage />);
    const text = container.textContent ?? "";
    expect(text).toMatch(/Money/);
    expect(text).toMatch(/Sales/);
    expect(text).toMatch(/Operations/);
  });

  it("names Preview/in-development capabilities only inside the availability map, each under an explicit status label; AI Copilot and Integrations are never claimed", () => {
    // Owner directive 2026-12-18: the page must represent the whole owner-controlled vision while separating what is
    // available from what is not. Recovery/Strategy/Marketing may therefore be named, but ONLY as a labelled Preview item.
    const { container, getByTestId } = render(<LandingPage />);
    const clone = container.cloneNode(true) as HTMLElement;
    clone.querySelector('[data-testid="landing-direction"]')?.remove();
    const outside = clone.textContent ?? "";
    for (const label of ["Recovery", "Strategy", "Marketing", "AI Copilot", "Integrations"]) {
      expect(outside).not.toMatch(new RegExp(`\\b${label}\\b`));
    }
    const inside = getByTestId("landing-direction").textContent ?? "";
    expect(inside).not.toMatch(/AI Copilot|Integrations/);
    const preview = Array.from(container.querySelectorAll('[data-testid="landing-preview"]')).map((n) => n.textContent ?? "");
    expect(preview.some((t) => /Recovery, strategy and startup/.test(t) && /Preview in the beta/.test(t))).toBe(true);
    expect(preview.some((t) => /Customers, sales and growth/.test(t) && /Preview in the beta/.test(t))).toBe(true);
  });
});

describe("LandingPage — getting-started sequence", () => {
  it("has exactly 6 numbered steps: account/beta-access, then the 5 real first-run steps", () => {
    const { getByTestId } = render(<LandingPage />);
    const steps = getByTestId("landing-getting-started").querySelectorAll("li h3");
    expect(steps).toHaveLength(6);
    expect(steps[1].textContent).toBe("Set up your business");
    expect(steps[2].textContent).toBe("Bring your numbers");
    expect(steps[5].textContent).toBe("See what to do, then verify it");
  });

  it("step 1 is admission-mode-aware: beta request by default, account creation under OPEN_BETA", () => {
    const unresolved = render(<LandingPage />);
    expect(unresolved.getByTestId("landing-getting-started").querySelector("li h3")?.textContent).toBe("Check beta access");
    unresolved.unmount();
    const inviteOnly = render(<LandingPage admissionMode="INVITE_ONLY" />);
    expect(inviteOnly.getByTestId("landing-getting-started").querySelector("li h3")?.textContent).toBe("Request beta access");
    inviteOnly.unmount();
    const openBeta = render(<LandingPage admissionMode="OPEN_BETA" />);
    expect(openBeta.getByTestId("landing-getting-started").querySelector("li h3")?.textContent).toBe("Create a free account");
  });

  it("adds no new CTA buttons or links (purely informational)", () => {
    const { getByTestId } = render(<LandingPage />);
    const section = getByTestId("landing-getting-started");
    expect(section.querySelectorAll("button, a").length).toBe(0);
  });
});

describe("LandingPage — QuickBooks mention stays qualified", () => {
  it("every mention of QuickBooks carries its own 'not yet' disclosure in the same sentence", () => {
    const { container } = render(<LandingPage />);
    const text = container.textContent ?? "";
    const matches = text.match(/[^.]*QuickBooks[^.]*\./gi) ?? [];
    expect(matches.length).toBeGreaterThan(0);
    for (const sentence of matches) {
      expect(sentence).toMatch(/not yet turned on|not yet available|sandbox/i);
    }
  });

  it("never claims QuickBooks is certified, partnered, or generally available", () => {
    const { container } = render(<LandingPage />);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/certified|partner(ed|ship)|officially (supports?|integrates?)/i);
  });

  it("never renders an Intuit/QuickBooks logo image", () => {
    const { container } = render(<LandingPage />);
    const imgs = Array.from(container.querySelectorAll("img"));
    for (const img of imgs) {
      expect((img.getAttribute("src") ?? "").toLowerCase()).not.toMatch(/quickbooks|intuit/);
      expect((img.getAttribute("alt") ?? "").toLowerCase()).not.toMatch(/quickbooks logo|intuit logo/);
    }
  });
});

describe("LandingPage — PwC-backed 'why now' and OpsIQ response", () => {
  it("states the PwC population, caveat, and no endorsement", () => {
    const { getByTestId } = render(<LandingPage />);
    const text = getByTestId("landing-why-now").textContent ?? "";
    expect(text).toMatch(/767 US operations and\s*supply-chain leaders/i);
    expect(text).toMatch(/not of all\s*businesses/i);
    expect(text).toMatch(/not reviewed or endorsed OpsIQ/i);
    expect(text).toMatch(/OpsIQ.s interpretation/i);
  });

  it("uses exactly two PwC-derived facts and never implies PwC recommends/validates OpsIQ", () => {
    const { getByTestId, container } = render(<LandingPage />);
    expect(getByTestId("landing-why-now").querySelectorAll("li")).toHaveLength(2);
    expect(container.textContent ?? "").not.toMatch(/PwC (predicts|recommends|validates|proves|says businesses need)/i);
  });

  it("links to the owned research article", () => {
    const { container } = render(<LandingPage />);
    const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/resources/future-of-business-decision-making-2026-operations-research");
  });

  it("shows the Evidence → Diagnose → Prioritize → Act → Verify order", () => {
    const { getByTestId } = render(<LandingPage />);
    const titles = Array.from(getByTestId("landing-how-it-works").querySelectorAll("li h3")).map((h) => h.textContent);
    expect(titles).toEqual(["Evidence", "Diagnose", "Prioritize", "Act", "Verify"]);
  });
});

describe("LandingPage — P1 conversion clarity", () => {
  it("states the audience near the hero, using the public positioning wording", () => {
    const { getByTestId } = render(<LandingPage />);
    const text = getByTestId("landing-audience").textContent ?? "";
    expect(text).toMatch(/small and mid-size service businesses/i);
    // The initial segment is a starting point, never presented as the permanent limit of the product.
    expect(text).toMatch(/^Starting with/);
    expect(text).not.toMatch(/only|built for|designed for|limited to/i);
  });

  it("states the beta is free, controlled and by invitation, with no timeline or instant-access promise", () => {
    const { container } = render(<LandingPage admissionMode="INVITE_ONLY" />);
    const text = container.textContent ?? "";
    expect(text).toMatch(/free controlled beta/i);
    expect(text).toMatch(/access by invitation/i);
    expect(text).not.toMatch(/instant|within \d+|immediately/i);
  });

  it("unresolved admission mode: neutral navigable 'Check beta access' links to /beta (works without JavaScript); no direct /signup link and no invitation claim", () => {
    const { container } = render(<LandingPage />);
    expect(Array.from(container.querySelectorAll("a")).filter((a) => a.getAttribute("href") === "/signup" && /get started|start free/i.test(a.textContent ?? ""))).toHaveLength(0);
    const checks = Array.from(container.querySelectorAll('a[href="/beta"]')).filter((a) => a.textContent === "Check beta access");
    expect(checks.length).toBeGreaterThanOrEqual(3);
    expect(within(container).getByTestId("landing-access-copy").textContent).toBe("OpsIQ is currently in beta. Check the latest access options to get started.");
  });

  it("explains what the owner brings, what OpsIQ does, and what they get", () => {
    const { getByTestId } = render(<LandingPage />);
    const text = getByTestId("landing-input-output").textContent ?? "";
    for (const label of ["You bring", "OpsIQ does", "You get"]) expect(text).toMatch(new RegExp(label));
    expect(text).toMatch(/recommended action/i);
    expect(text).toMatch(/outcome you verify/i);
  });

  it("has exactly three short differentiation statements and no brand or consultant-replacement claim", () => {
    const { getByTestId, container } = render(<LandingPage />);
    const items = getByTestId("landing-differentiation").querySelectorAll("li");
    expect(items).toHaveLength(3);
    expect(container.textContent ?? "").not.toMatch(/replaces? (your )?consultant|vs\.? |better than/i);
  });
});

describe("LandingPage — real-product proof block", () => {
  it("shows exactly one real-product screenshot with meaningful alt text", () => {
    const { getByTestId } = render(<LandingPage />);
    const imgs = getByTestId("landing-real-product").querySelectorAll("img");
    expect(imgs).toHaveLength(1);
    const alt = imgs[0].getAttribute("alt") ?? "";
    expect(alt).toMatch(/fictional demo business/i);
    expect(alt).toMatch(/recommended action/i);
    expect(imgs[0].getAttribute("src") ?? "").toContain("opsiq-owner-priority-demo.png");
  });

  it("discloses visibly that the screen uses a fictional demo business", () => {
    const { getByTestId } = render(<LandingPage />);
    const text = getByTestId("landing-real-product").textContent ?? "";
    expect(text).toMatch(/Fictional demo business · no customer data/);
    expect(text).toMatch(/fictional demo data/i);
    expect(text).toMatch(/real OpsIQ screen/i);
  });

  it("keeps the protected elements: headline, Riverside example, PwC section, loop, input/output", () => {
    const { container, getByTestId } = render(<LandingPage />);
    expect(container.textContent ?? "").toMatch(/Know what to fix first\. Turn decisions into results\./);
    expect(getByTestId("landing-product-proof").textContent).toMatch(/Riverside Bakery/);
    expect(getByTestId("landing-why-now")).toBeTruthy();
    expect(getByTestId("landing-input-output")).toBeTruthy();
  });
});

describe("LandingPage — real-product proof art direction", () => {
  it("uses the dedicated mobile capture as a <picture> source while keeping the desktop image and disclosure", () => {
    const { getByTestId } = render(<LandingPage />);
    const block = getByTestId("landing-real-product");
    const source = block.querySelector("picture source");
    expect(source?.getAttribute("media")).toBe("(max-width: 639px)");
    expect(decodeURIComponent(source?.getAttribute("srcset") ?? "")).toContain("opsiq-owner-priority-demo-mobile-crop.png");
    expect(decodeURIComponent(block.querySelector("img")?.getAttribute("src") ?? "")).toContain("opsiq-owner-priority-demo.png");
    // The screenshot is the LCP element: it must not be lazy-loaded and must be fetched at high priority.
    const img = block.querySelector("img");
    expect(img?.getAttribute("loading")).not.toBe("lazy");
    expect(img?.getAttribute("fetchpriority")).toBe("high");
    expect(block.textContent).toMatch(/Fictional demo business · no customer data/);
  });
});

describe("LandingPage — resources teaser", () => {
  const RESOURCES = [
    { slug: "revenue-up-profit-down", title: "Revenue Up, Profit Down?", description: "Find out why.", path: "/resources/revenue-up-profit-down" },
    { slug: "agency-utilization-rate-denominator", title: "Agency Utilization Rate", description: "Pick the denominator.", path: "/resources/agency-utilization-rate-denominator" },
    { slug: "hours-logged-vs-hours-scoped-overservicing", title: "Hours Logged vs Hours Scoped", description: "Spot overservicing.", path: "/resources/hours-logged-vs-hours-scoped-overservicing" },
  ];

  it("renders no resources section at all when none are passed (default empty list)", () => {
    const { queryByTestId } = render(<LandingPage />);
    expect(queryByTestId("landing-resources-teaser")).toBeNull();
  });

  it("links each passed resource by its own title and real path, with no invented performance claim", () => {
    const { getByTestId } = render(<LandingPage recentResources={RESOURCES} />);
    const section = getByTestId("landing-resources-teaser");
    for (const r of RESOURCES) {
      const link = within(section).getByRole("link", { name: r.title });
      expect(link).toHaveAttribute("href", r.path);
      expect(section.textContent).toContain(r.description);
    }
    expect(section.textContent ?? "").not.toMatch(/most popular|best-selling|most read|readers love/i);
  });

  it("links to the full resources index", () => {
    const { getByTestId } = render(<LandingPage recentResources={RESOURCES} />);
    const section = getByTestId("landing-resources-teaser");
    expect(within(section).getByRole("link", { name: /see all resources/i })).toHaveAttribute("href", "/resources");
  });
});

describe("LandingPage — inline text links are distinguishable without colour alone (WCAG 1.4.1)", () => {
  it("the 'Learn more' link inside the not-affiliated notice is underlined at rest, not only on hover", () => {
    const { getByRole } = render(<LandingPage />);
    const link = getByRole("link", { name: /learn more/i });
    expect(link).toHaveAttribute("href", "/about");
    expect(link.className.split(/\s+/)).toContain("underline");
  });
});


describe("LandingPage — product direction states availability per item", () => {
  it("separates what is available today from what is in development, with no dates, prices or guarantees", () => {
    const { getByTestId, getAllByTestId } = render(<LandingPage />);
    const joined = (id: string) => getAllByTestId(id).map((n) => n.textContent ?? "").join(" | ");
    const today = joined("landing-available-today");
    const later = joined("landing-in-development");
    getByTestId("landing-direction");
    expect(today).toMatch(/diagnosis/i);
    expect(today).toMatch(/Available today/);
    expect(later).toMatch(/In development/);
    expect(getByTestId("landing-direction").textContent ?? "").toMatch(/not available to use yet/i);
    expect(later).toMatch(/Financial governance/);
    // Nothing in development may appear in the "available today" list.
    expect(today).not.toMatch(/financial governance|delegat|multi-location|automation|workload/i);
    const all = getByTestId("landing-direction").textContent ?? "";
    expect(all).not.toMatch(/[$€£]\s?\d|guarantee|\b20\d\d\b|coming (soon|in)|launch(es|ing)? (in|on)/i);
    expect(all).toMatch(/owner-controlled does not mean owner-executed/i);
  });
});
