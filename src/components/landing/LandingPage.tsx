import { getImageProps } from "next/image";
import Link from "next/link";
import { PublicLink } from "@/components/navigation/PublicLink";
import { Badge } from "@/ui/primitives";
import { PublicBetaCta, PublicBetaText, PublicBetaSwitch } from "@/components/landing/PublicBetaCta";
import { PublicSiteHeader } from "@/components/landing/PublicSiteHeader";
import { PublicSiteFooter } from "@/components/landing/PublicSiteFooter";

/**
 * Public, logged-out landing page for first-time visitors.
 *
 * Presentational only: no business logic, no permission checks, no state
 * transitions, no data fetching. Authenticated routing is handled by the
 * server route (src/app/page.tsx), which renders this component only for
 * logged-out visitors. The one exception is BetaAccessCta, a small client
 * component (controlled-beta capture form) rendered as a child here — all of
 * its own logic (validation, persistence, dedup) lives server-side in
 * POST /api/beta-requests, never in this page.
 *
 * Every claim on this page is backed by a real, shipped OpsIQ concept (see
 * the PR description's claim registry). The product-proof sequence on the
 * right of the hero uses a clearly fictional example business, entirely
 * built from real domain concepts (finding, severity, priority, owner-role
 * action, verification) -- never a fabricated confidence percentage,
 * forecast, integration badge, AI-chat control, or customer outcome.
 */

const primaryCta =
  "inline-flex items-center justify-center font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 bg-primary text-primary-foreground hover:bg-primary/90 dark:bg-blue-700 dark:text-white dark:hover:bg-blue-800 shadow-sm h-12 px-6 text-base rounded-lg";

const secondaryCta =
  "inline-flex items-center justify-center font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 border border-border bg-background text-foreground hover:bg-muted h-12 px-6 text-base rounded-lg";

/**
 * The platform map: the full owner-controlled system with the availability of each area stated explicitly.
 *  - "available": usable in the free beta today (live, not marked Preview in the product, and exercised in production).
 *  - "preview": a surface that exists inside the beta and is labelled Preview there, or that is only partly usable.
 *  - "development": not usable yet. No dates, prices or promises. Moving an item to a higher status needs production evidence.
 * Listing the whole direction is deliberate (the initial segment is not the limit of the product); the status tag is what
 * keeps the page honest. Each item names only domains that exist as concepts in the product.
 */
type CapabilityStatus = "available" | "preview" | "development";
const CAPABILITIES: { status: CapabilityStatus; title: string; body: string }[] = [
  { status: "available", title: "Business diagnosis", body: "Money, Sales and Operations findings ranked by severity, each with the evidence behind it." },
  { status: "available", title: "Decision priority", body: "One main target at a time, with why it comes first and what is still missing." },
  { status: "available", title: "Evidence and trust", body: "Every finding shows the number behind it; missing data is shown as a gap, never hidden." },
  { status: "available", title: "Outcome record", body: "What you decided and what actually happened, kept separate from what was predicted." },
  { status: "preview", title: "Work execution and proof", body: "Assign a task to a role, require proof of completion, then review it." },
  { status: "preview", title: "Customers, sales and growth", body: "Customer records, marketing campaigns and growth moves." },
  { status: "preview", title: "Procurement, vendors and compliance", body: "Purchase orders, vendors, licences, permits and deadlines." },
  { status: "preview", title: "Recovery, strategy and startup", body: "Turnaround plans, option checks (hire, buy, price, expand) and startup tools." },
  { status: "development", title: "Financial governance and cash protection", body: "Limits and safeguards on spending and cash." },
  { status: "development", title: "Staff accountability and training", body: "SOPs, training and measured follow-through by staff." },
  { status: "development", title: "Remote and multi-location ownership", body: "One owner view across sites, people and routines." },
  { status: "development", title: "Governed automation and learning", body: "Routine, authorised work done within limits you set; verified outcomes improve future advice." },
];
const CAPABILITY_LABEL: Record<CapabilityStatus, string> = {
  available: "Available today",
  preview: "Preview in the beta",
  development: "In development",
};
const CAPABILITY_BADGE: Record<CapabilityStatus, "success-accessible" | "warning-accessible" | "muted-accessible"> = {
  available: "success-accessible",
  preview: "warning-accessible",
  development: "muted-accessible",
};

/** "How OpsIQ works" — the real loop: every domain diagnosis follows this order today. */
const HOW_IT_WORKS = [
  {
    title: "Evidence",
    body: "Start from the numbers you already track. Each finding shows the metric and value behind it, and missing data is shown as a gap.",
  },
  {
    title: "Diagnose",
    body: "Run a structured diagnosis on Money, Sales, or Operations from the numbers you already track.",
  },
  {
    title: "Prioritize",
    body: "Findings are ordered by severity and urgency, not just listed — you see what matters most first.",
  },
  {
    title: "Act",
    body: "Every finding comes with a recommended action: who owns it, and a timeframe.",
  },
  {
    title: "Verify",
    body: "Mark an action's real outcome afterward. What happened stays separate from what was predicted.",
  },
];

/**
 * Getting started — the real, shipped first-run sequence (first-run-router.ts: NEEDS_BUSINESS ->
 * NEEDS_EVIDENCE -> NEEDS_DIAGNOSIS), steps 2-6. Step 1 (account vs. beta request) is admission-mode-aware
 * and rendered separately via PublicBetaSwitch, never hardcoded here.
 *
 * The QuickBooks line is deliberately qualified: QuickBooks Online connectivity is built and exercised in
 * OpsIQ's own sandbox/acceptance environment (see docs/opsiq/product/QBO_V1_SANDBOX_ACCEPTANCE_RUNBOOK.md),
 * but no QuickBooks configuration of any kind exists in Production today (verified directly against the
 * Vercel project's environment variables: every QUICKBOOKS_* value is git-branch-scoped to a Preview
 * deployment; QUICKBOOKS_FIRST_RUN_OFFER_ENABLED does not exist at all) -- so it is never offered to a new
 * sign-up yet. "Built and tested in our own sandbox, not yet turned on for sign-ups" is the honest claim;
 * see landing-page.test.tsx's "QuickBooks mention stays qualified" test, which pins this wording.
 */
const GETTING_STARTED_STEPS = [
  {
    title: "Set up your business",
    body: "Tell OpsIQ your business's name and a few basics.",
  },
  {
    title: "Bring your numbers",
    body: "Today that means entering the few figures OpsIQ needs yourself. OpsIQ can also read QuickBooks Online automatically — that's built and tested in our own sandbox, not yet turned on for sign-ups.",
  },
  {
    title: "Say how reliable they are",
    body: "Estimates are fine. You flag which numbers are solid and which are a guess, so a guess is never treated as proof.",
  },
  {
    title: "Get your first diagnosis",
    body: "OpsIQ reads what you gave it and runs your first diagnosis itself — no extra step from you, even if you close the tab.",
  },
  {
    title: "See what to do, then verify it",
    body: "Review the prioritized finding and its recommended action, then come back later and record what actually happened.",
  },
];

/** Input -> output: each line maps to shipped behavior described elsewhere on this page. */
const INPUT_OUTPUT = [
  {
    label: "You bring",
    body: "The business numbers you already track for Money, Sales, or Operations.",
  },
  {
    label: "OpsIQ does",
    body: "Checks the evidence, finds what needs attention, ranks it, and explains why.",
  },
  {
    label: "You get",
    body: "A finding, its priority and reason, a recommended action, and a record of the outcome you verify.",
  },
];

/** Differentiation: short, current-product statements only. No brands, no consultant-replacement claim. */
const DIFFERENTIATORS = [
  {
    title: "Not another dashboard",
    body: "OpsIQ helps decide what deserves attention first, not just display numbers.",
  },
  {
    title: "Not generic AI advice",
    body: "Recommendations are tied to structured evidence and visible missing information.",
  },
  {
    title: "Not a task tracker",
    body: "OpsIQ helps decide which action matters before the work is tracked.",
  },
];

/** Trust concepts — each one describes real, shipped behavior, not a generic claim. */
const TRUST_POINTS = [
  {
    title: "Findings are tied to evidence",
    body: "Every finding shows the metric and value behind it — not just a conclusion.",
  },
  {
    title: "Missing data is shown, not hidden",
    body: "When required information is missing, OpsIQ shows the gap instead of hiding it.",
  },
  {
    title: "You control every action",
    body: "OpsIQ recommends; nothing runs, sends, or changes anything on its own.",
  },
  {
    title: "Outcomes stay honest",
    body: "A verified outcome is recorded separately from the original recommendation — never blended together.",
  },
];

/** PwC-derived facts. Population caveat is part of the wording; see docs/opsiq/marketing/PUBLIC_POSITIONING_EVIDENCE.md. */
const WHY_NOW_FACTS = [
  "89% said their technology investments had not fully delivered expected results.",
  "87% said poor data quality had affected their organization\u2019s ability to achieve value from digital initiatives.",
];

const PROOF_ALT =
  "OpsIQ Owner Home for a fictional demo business, showing the main business target (build at least two weeks of operating cash), the recommended action, and the first reason it comes first.";

// Same screen, two captures (art direction): desktop 1440px, and a real 390px-viewport capture for mobile.
const { props: proofDesktop } = getImageProps({
  src: "/marketing/opsiq-owner-priority-demo.png",
  alt: PROOF_ALT,
  width: 1440,
  height: 632,
  quality: 90,
  sizes: "(min-width: 1152px) 1104px, 100vw",
  // This capture is the page's largest contentful paint on every viewport: fetch it at high priority, not lazily.
  preload: true,
  fetchPriority: "high",
});
// Phones show only the top 300px of the 390px-wide capture, so they get a rectangular crop of just that part (smaller file).
const { props: proofPhone } = getImageProps({
  src: "/marketing/opsiq-owner-priority-demo-mobile-crop.png",
  alt: PROOF_ALT,
  width: 1170,
  height: 912,
  quality: 90,
  sizes: "100vw",
});
const { props: proofMobile } = getImageProps({
  src: "/marketing/opsiq-owner-priority-demo-mobile.png",
  alt: PROOF_ALT,
  width: 1170,
  height: 1506,
  quality: 90,
  sizes: "100vw",
});

export interface LandingPageResource {
  slug: string;
  title: string;
  description: string;
  path: string;
}

export default function LandingPage({
  admissionMode = null,
  recentResources = [],
}: { admissionMode?: string | null; recentResources?: LandingPageResource[] } = {}) {
  return (
    <main className="flex min-h-screen flex-col bg-background text-foreground">
      <PublicSiteHeader admissionMode={admissionMode} />

      {/* Hero: outcome headline, one primary action, and the real product screen in the first view. The copy is a
          hypothesis (owner directive), not a proven winner. Text stays short so the product is visible on a phone
          without scrolling past a wall of type. */}
      <section className="mx-auto grid w-full max-w-6xl grid-cols-1 items-center gap-6 px-4 pb-6 pt-4 sm:px-6 lg:grid-cols-[1.1fr_1fr] lg:gap-12 lg:pb-12 lg:pt-10">
        <div>
          <p className="inline-flex items-center rounded-full border border-border px-3 py-1 text-xs font-medium text-muted-foreground">
            <PublicBetaText field="heroBadge" initialMode={admissionMode} />
          </p>
          <h1 className="mt-3 font-display text-[1.7rem] font-bold leading-tight tracking-tight sm:text-4xl lg:text-5xl">
            Know what to fix first. Turn decisions into results.
          </h1>
          <p className="mt-2 text-[15px] leading-snug text-muted-foreground sm:mt-3 sm:text-lg">
            One owner-controlled system for business intelligence, financial governance, work execution, evidence and
            accountability &mdash; built to reduce how much of your business runs through you.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2 sm:mt-5 sm:gap-3">
            <PublicBetaCta triggerClassName={`${primaryCta} min-h-11 px-5`} initialMode={admissionMode} />
            <Link href="#how" className={`${secondaryCta} min-h-11 px-5`}>
              See how it works
            </Link>
          </div>
          <p className="mt-2 text-xs text-muted-foreground sm:text-sm" data-testid="landing-access-copy">
            <PublicBetaText field="supportingCopy" initialMode={admissionMode} />
          </p>
          <p className="mt-2 text-xs text-muted-foreground sm:text-sm" data-testid="landing-audience">
            Starting with small and mid-size service businesses, so you can see what deserves attention first.{" "}
            <PublicLink href="/agency" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
              Try the free diagnostic, no sign-up
            </PublicLink>
            .
          </p>
        </div>

        {/* Real-product proof: one unaltered screenshot of the shipped Owner Home (rectangular crop only), fictional demo
            business. Below 640px the same screen, captured at a real 390px viewport, is used so the text stays readable;
            the container has a fixed height (or aspect ratio at sm) per breakpoint, so its size never depends on which art-directed
            capture loads and the page does not shift (CLS) or become a wall of image. */}
        <figure data-testid="landing-real-product" className="min-w-0">
          <div className="h-[300px] overflow-hidden rounded-xl border border-border bg-background shadow-sm sm:aspect-[1440/632] sm:h-auto lg:mx-auto lg:aspect-auto lg:h-[520px] lg:max-w-[460px]">
            <picture>
              <source media="(max-width: 639px)" srcSet={proofPhone.srcSet} sizes="100vw" width={1170} height={912} />
              <source media="(min-width: 1024px)" srcSet={proofMobile.srcSet} sizes="460px" width={1170} height={1506} />
              <img {...proofDesktop} alt={PROOF_ALT} className="h-auto w-full object-cover object-top" />
            </picture>
          </div>
          <figcaption className="mt-2 text-xs font-medium text-muted-foreground">
            Fictional demo business &middot; no customer data. A real OpsIQ screen using fictional demo data.
          </figcaption>
        </figure>
      </section>

      {/* How it works: the real loop beside a clearly-labelled illustrative example. */}
      <section id="how" className="mx-auto w-full max-w-6xl scroll-mt-16 px-4 py-8 sm:px-6" data-testid="landing-how-it-works">
        <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">How OpsIQ works</h2>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          From the numbers you already have to a decision, an action and a verified result &mdash; the same order every time.
        </p>
        <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
          <ol className="grid grid-cols-1 gap-3">
            {HOW_IT_WORKS.map((item, i) => (
              <li key={item.title} className="flex gap-3 rounded-lg border border-border bg-background p-4 text-left">
                <span aria-hidden="true" className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                  {i + 1}
                </span>
                <div>
                  <h3 className="text-base font-semibold">{item.title}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{item.body}</p>
                </div>
              </li>
            ))}
          </ol>

          {/* Illustration, not a demonstration of live data: a clearly-labelled fictional business walked through the real
              decision loop so it can never be mistaken for a customer result. */}
          <div className="rounded-xl border border-border bg-background p-5 shadow-sm" data-testid="landing-product-proof">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Illustrative example &middot; not a real customer
            </p>
            <p className="mt-1 font-display text-sm font-semibold text-foreground">Riverside Bakery (example business)</p>
            <ol className="mt-4 flex flex-col gap-3">
              <li className="border-l-2 pl-4" style={{ borderColor: "var(--border)" }}>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Business signal</p>
                <p className="mt-0.5 text-sm text-foreground">Latest financial snapshot: cash on hand down, overdue receivables up.</p>
              </li>
              <li className="border-l-2 pl-4" style={{ borderColor: "var(--accent-ink)" }}>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Finding</p>
                <p className="mt-0.5 text-sm text-foreground">Overdue receivables now exceed 45 days of revenue.</p>
              </li>
              <li className="border-l-2 pl-4" style={{ borderColor: "var(--accent-ink)" }}>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Why it matters</p>
                <p className="mt-0.5 text-sm text-foreground">A sustained cash-survival risk, not just a slow month.</p>
              </li>
              <li className="border-l-2 pl-4" style={{ borderColor: "var(--destructive)" }}>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Priority</p>
                <p className="mt-0.5">
                  <Badge variant="destructive-accessible">Critical &middot; highest priority this cycle</Badge>
                </p>
              </li>
              <li className="border-l-2 pl-4" style={{ borderColor: "var(--accent-ink)" }}>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Recommended action</p>
                <p className="mt-0.5 text-sm text-foreground">Call the top 3 overdue accounts. Owner &middot; this week.</p>
              </li>
              <li className="border-l-2 pl-4" style={{ borderColor: "var(--success-text)" }}>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Evidence &amp; verification</p>
                <p className="mt-0.5 text-sm text-foreground">
                  Tied to the business&rsquo;s own receivables data. The owner checks what happened and records the
                  outcome &mdash; OpsIQ doesn&rsquo;t detect payment automatically.
                </p>
              </li>
            </ol>
          </div>
        </div>
      </section>

      {/* The platform map: the whole owner-controlled system with availability stated per area. Informational only: no
          buttons, so CTA counts are unaffected. */}
      <section id="platform" className="mx-auto w-full max-w-6xl scroll-mt-16 px-4 py-8 sm:px-6" data-testid="landing-direction">
        <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
          One owner-controlled system, built step by step
        </h2>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          OpsIQ is being built to connect business intelligence, financial governance, work execution, evidence,
          accountability and continuous improvement in one system. Owner-controlled does not mean owner-executed:
          material decisions stay with you, and routine authorised work is meant to be delegated safely. Each area below
          says plainly whether you can use it today.
        </p>
        <div className="mt-6 grid grid-cols-1 gap-3 lg:grid-cols-3">
          {(["available", "preview", "development"] as const).map((status) => (
            <div
              key={status}
              className="rounded-lg border border-border bg-background p-4 text-left"
              data-testid={status === "available" ? "landing-available-today" : status === "preview" ? "landing-preview" : "landing-in-development"}
            >
              <Badge variant={CAPABILITY_BADGE[status]}>{CAPABILITY_LABEL[status]}</Badge>
              <ul className="mt-3 flex flex-col gap-3">
                {CAPABILITIES.filter((c) => c.status === status).map((c) => (
                  <li key={c.title}>
                    <h3 className="text-sm font-semibold">{c.title}</h3>
                    <p className="mt-0.5 text-sm text-muted-foreground">{c.body}</p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          &ldquo;Preview&rdquo; means the screen exists in the beta and is labelled Preview there; it may be incomplete.
          &ldquo;In development&rdquo; items are not available to use yet. No dates, prices or outcomes are promised for them.
        </p>
      </section>

      {/* Input -> output, plus three short differentiators. Replaces the earlier
          "without/with a diagnosis" bridge so the page does not get longer. */}
      <section className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6" data-testid="landing-input-output">
        <h2 className="text-center font-display text-2xl font-bold tracking-tight sm:text-3xl">
          What you bring, and what you get
        </h2>
        <dl className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
          {INPUT_OUTPUT.map((item) => (
            <div key={item.label} className="rounded-lg border border-border bg-background p-5">
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{item.label}</dt>
              <dd className="mt-2 text-sm text-foreground">{item.body}</dd>
            </div>
          ))}
        </dl>
        <ul className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3" data-testid="landing-differentiation">
          {DIFFERENTIATORS.map((item) => (
            <li key={item.title} className="border-l-2 py-1 pl-4" style={{ borderColor: "var(--accent-ink)" }}>
              <p className="text-sm font-semibold">{item.title}</p>
              <p className="mt-1 text-sm text-muted-foreground">{item.body}</p>
            </li>
          ))}
        </ul>
      </section>

      {/* A route to experience the product's reasoning without registering. Reuses the existing /agency decision
          diagnostic (a pre-filled example that runs in the browser) and the calculators; nothing is a new engine and
          nothing here collects data. */}
      <section className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6" data-testid="landing-try-without-signup">
        <div className="rounded-xl border border-border bg-background p-5 sm:flex sm:items-center sm:justify-between sm:gap-6">
          <div>
            <h2 className="font-display text-xl font-bold tracking-tight sm:text-2xl">See it work before you sign up</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Walk through the seven-step cycle on real product screens with a fictional business, run the free decision
              diagnostic with example numbers, or use a calculator. No account, nothing saved.
            </p>
          </div>
          <div className="mt-4 flex flex-wrap gap-3 sm:mt-0 sm:flex-1 sm:justify-end">
            <PublicLink href="/demo" className={`${secondaryCta} min-h-11 px-5`} data-testid="landing-product-demo-link">
              Product walkthrough
            </PublicLink>
            <PublicLink href="/agency" className={`${secondaryCta} min-h-11 px-5`}>
              Try the diagnostic
            </PublicLink>
            <PublicLink href="/tools" className={`${secondaryCta} min-h-11 px-5`}>
              Calculators
            </PublicLink>
          </div>
        </div>
      </section>

      {/* Getting started — the real first-run sequence, not the ongoing diagnosis loop below. Purely
          informational: no buttons here, so CTA counts elsewhere on the page are unaffected. */}
      <section className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6" data-testid="landing-getting-started">
        <h2 className="text-center font-display text-2xl font-bold tracking-tight sm:text-3xl">
          How you get started
        </h2>
        <ol className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <li className="rounded-lg border border-border bg-background p-4 text-left shadow-sm">
            <span className="font-display text-sm font-semibold text-muted-foreground">01</span>
            <h3 className="mt-1 text-base font-semibold">
              <PublicBetaSwitch open="Create a free account" invite="Request beta access" neutral="Check beta access" initialMode={admissionMode} />
            </h3>
            <p className="mt-2 text-sm text-muted-foreground">
              <PublicBetaSwitch
                open="No credit card required."
                invite="We'll set you up once a spot opens — no credit card required."
                neutral="Check the latest access options. No credit card required."
                initialMode={admissionMode}
              />
            </p>
          </li>
          {GETTING_STARTED_STEPS.map((item, i) => (
            <li key={item.title} className="rounded-lg border border-border bg-background p-4 text-left shadow-sm">
              <span className="font-display text-sm font-semibold text-muted-foreground">
                {String(i + 2).padStart(2, "0")}
              </span>
              <h3 className="mt-1 text-base font-semibold">{item.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{item.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Why now: independent context, clearly separated from OpsIQ's own interpretation. */}
      <section className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6" data-testid="landing-why-now">
        <h2 className="text-center font-display text-2xl font-bold tracking-tight sm:text-3xl">
          Why this matters now
        </h2>
        <p className="mt-4 text-center text-sm text-muted-foreground">
          PwC&rsquo;s 2026 Digital Trends in Operations Survey asked 767 US operations and
          supply-chain leaders about technology investment.
        </p>
        <ul className="mt-6 grid grid-cols-1 gap-4">
          {WHY_NOW_FACTS.map((fact) => (
            <li key={fact} className="border-l-2 py-1 pl-5 text-sm text-foreground" style={{ borderColor: "var(--accent-ink)" }}>
              {fact}
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-muted-foreground">
          These are the views of the surveyed US operations and supply-chain leaders, not of all
          businesses or of owner-led companies. PwC is cited as independent context only and has
          not reviewed or endorsed OpsIQ.
        </p>
        <div className="mt-6 rounded-lg border border-border bg-background p-5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            OpsIQ&rsquo;s interpretation
          </p>
          <p className="mt-2 text-sm text-foreground">
            Owning a tool is not the same as getting a result. Decisions need clear evidence,
            an order of priority, an owned action, and a check on what actually happened. That is
            what OpsIQ is built to do today.
          </p>
          <p className="mt-3 text-sm">
            <Link href="/resources/future-of-business-decision-making-2026-operations-research" className="text-[var(--primary-text)] hover:underline">
              Read the research notes &rarr;
            </Link>
          </p>
        </div>
      </section>

      {/* Resources — compact, newest-first teaser; no performance/popularity claims, just the
          guide's own title and description. Full list and canonical URLs live at /resources. */}
      {recentResources.length > 0 && (
        <section className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6" data-testid="landing-resources-teaser">
          <h2 className="text-center font-display text-2xl font-bold tracking-tight sm:text-3xl">
            Resources for business owners
          </h2>
          <p className="mt-4 text-center text-sm text-muted-foreground">
            Free, plain-language guides on reading your own numbers and deciding what to do next.
          </p>
          <ul className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-3">
            {recentResources.map((resource) => (
              <li key={resource.slug} className="rounded-lg border border-border bg-background p-5 text-left shadow-sm">
                <h3 className="text-base font-semibold">
                  <Link href={resource.path} className="text-foreground hover:text-[var(--primary-text)] hover:underline">
                    {resource.title}
                  </Link>
                </h3>
                <p className="mt-2 text-sm text-muted-foreground">{resource.description}</p>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-center text-sm">
            <Link href="/resources" className="text-[var(--primary-text)] hover:underline">
              See all resources &rarr;
            </Link>
          </p>
        </section>
      )}

      {/* Evidence & trust — concrete, verifiable product behavior, not generic assurance copy. */}
      <section className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
        <h2 className="text-center font-display text-2xl font-bold tracking-tight sm:text-3xl">
          Why trust what it tells you
        </h2>
        <ul className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2">
          {TRUST_POINTS.map((item) => (
            <li key={item.title} className="border-l-2 pl-5 py-1" style={{ borderColor: "var(--accent-ink)" }}>
              <h3 className="text-base font-semibold">{item.title}</h3>
              <p className="mt-1.5 text-sm text-muted-foreground">{item.body}</p>
            </li>
          ))}
        </ul>
      </section>

      {/* Final CTA */}
      <section className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 text-center">
        <h2 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
          See what OpsIQ finds in your business.
        </h2>
        <div className="mt-8 flex w-full flex-col items-center gap-3 sm:w-auto sm:flex-row sm:justify-center">
          <PublicBetaCta triggerClassName={`${primaryCta} w-full sm:w-auto`} initialMode={admissionMode} />
          <PublicLink href="/login" className={`${secondaryCta} w-full sm:w-auto`}>
            Sign in
          </PublicLink>
        </div>
      </section>

      {/* Small, secondary disambiguation notice -- must not visually compete with the Final CTA
          above it (muted, small text, no button styling). */}
      <section className="mx-auto w-full max-w-2xl px-4 pb-8 sm:px-6 text-center">
        <p className="text-sm text-muted-foreground">
          <strong>Looking for a different OpsIQ?</strong> There are several unrelated products
          that also go by &quot;OpsIQ.&quot; We&apos;re not affiliated with any of them.{" "}
          <Link href="/about" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
            Learn more →
          </Link>
        </p>
      </section>

      <PublicSiteFooter />
    </main>
  );
}
