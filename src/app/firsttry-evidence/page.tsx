import type { Metadata } from "next";
import { MarketplaceLink, ProductPageViewTracker } from "@/components/firsttry-evidence/FirstTryTracking";
import { serializeJsonLd } from "@/services/resources/resource-seo";
import { absoluteUrl } from "@/lib/site";
import {
  DOCS_STATUS_TEXT,
  DOCS_URL,
  GETTING_STARTED_URL,
  EVIDENCE_DESCRIPTION,
  EVIDENCE_PATH,
  EVIDENCE_TITLE,
  FAQ,
  HOW_IT_WORKS,
  LIMITATIONS,
  MARKETPLACE_NAME_NOTE,
  MARKETPLACE_URL,
  PRODUCT_DESCRIPTOR,
  PROBLEM_POINTS,
  SECURITY_POINTS,
  SHIPPED_TODAY,
  CURRENT_VERSION_NOTICE,
  STANDALONE_STATEMENT,
  TAGLINE,
  USE_CASES,
} from "@/services/public-site/evidence-content";

// Title is 60 characters or fewer so search results do not truncate it. Open Graph and Twitter images are the
// product's own generated card (opengraph-image.tsx / twitter-image.tsx), not the OpsIQ site card.
export const metadata: Metadata = {
  title: EVIDENCE_TITLE,
  description: EVIDENCE_DESCRIPTION,
  alternates: { canonical: absoluteUrl(EVIDENCE_PATH) },
  openGraph: {
    title: EVIDENCE_TITLE,
    description: EVIDENCE_DESCRIPTION,
    url: absoluteUrl(EVIDENCE_PATH),
    type: "website",
    siteName: "FirstTry Evidence",
  },
  twitter: { card: "summary_large_image", title: EVIDENCE_TITLE, description: EVIDENCE_DESCRIPTION },
};

/** WebPage about the product. No SoftwareApplication, rating, review, offer, installation data or organization claim. */
export const EVIDENCE_JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebPage",
      "@id": `${absoluteUrl(EVIDENCE_PATH)}#webpage`,
      url: absoluteUrl(EVIDENCE_PATH),
      name: EVIDENCE_TITLE,
      description: EVIDENCE_DESCRIPTION,
      about: { "@type": "Thing", name: "FirstTry Evidence", url: MARKETPLACE_URL },
    },
  ],
};

/** Primary button on the product's own --primary token. Wraps cleanly to two lines on a 320px screen. */
export const EVIDENCE_CTA_CLASS =
  "inline-flex min-h-12 items-center justify-center rounded-lg bg-primary px-6 py-2 text-center text-base font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

const h2 = "font-display text-2xl font-bold tracking-tight scroll-mt-4";
const section = "mt-14 scroll-mt-4";

function Cta({ location }: { location: "hero" | "lower" }) {
  return (
    <MarketplaceLink location={location} href={MARKETPLACE_URL} target="_blank" rel="noopener noreferrer" className={EVIDENCE_CTA_CLASS}>
      View on Atlassian Marketplace<span className="sr-only"> (opens in a new tab)</span>
    </MarketplaceLink>
  );
}

export default function FirstTryEvidencePage() {
  return (
    <main id="main" className="mx-auto w-full max-w-4xl flex-1 break-words px-6 py-12">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(EVIDENCE_JSON_LD) }} />
      <ProductPageViewTracker />

      <section id="overview" className="scroll-mt-4" aria-labelledby="evidence-h1">
        <p className="text-sm font-medium text-[var(--primary-text)]">FirstTry Evidence &middot; {PRODUCT_DESCRIPTOR}</p>
        <h1 id="evidence-h1" className="font-display mt-2 text-3xl font-bold tracking-tight sm:text-5xl">{TAGLINE}</h1>
        <p role="note" className="mt-4 max-w-2xl rounded-lg border border-border bg-muted p-4 text-base text-card-foreground">{CURRENT_VERSION_NOTICE}</p>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <Cta location="hero" />
          <span className="text-sm text-[var(--muted-foreground-accessible)]">{STANDALONE_STATEMENT}</span>
        </div>
        <p className="mt-3 max-w-2xl text-sm text-[var(--muted-foreground-accessible)]">{MARKETPLACE_NAME_NOTE} Price: Free, as listed.</p>
      </section>

      <section id="how-it-works" className={section} aria-labelledby="how">
        <h2 id="how" className={h2}>How it works</h2>
        <ol className="mt-4 grid gap-4 sm:grid-cols-3">
          {HOW_IT_WORKS.map((s, i) => (
            <li key={s.title} className="rounded-lg border border-border bg-card p-5 text-card-foreground">
              <span className="text-sm font-semibold text-[var(--primary-text)]">Step {i + 1}</span>
              <h3 className="mt-1 text-lg font-semibold">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--muted-foreground-accessible)]">{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className={section} aria-labelledby="problem">
        <h2 id="problem" className={h2}>The problem</h2>
        <ul className="mt-4 list-disc space-y-3 pl-5 text-base leading-relaxed text-muted-foreground">
          {PROBLEM_POINTS.map((p) => <li key={p}>{p}</li>)}
        </ul>
      </section>

      <section className={section} aria-labelledby="shipped">
        <h2 id="shipped" className={h2}>What release 3.0.0 does</h2>
        <ul className="mt-4 grid gap-4 sm:grid-cols-2">
          {SHIPPED_TODAY.map((i) => (
            <li key={i.title} className="rounded-lg border border-border bg-card p-5 text-card-foreground">
              <h3 className="text-lg font-semibold">{i.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--muted-foreground-accessible)]">{i.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className={section} aria-labelledby="use-cases">
        <h2 id="use-cases" className={h2}>What it is meant to help with</h2>
        <ul className="mt-4 space-y-4">
          {USE_CASES.map((u) => (
            <li key={u.title}>
              <h3 className="text-base font-semibold">{u.title}</h3>
              <p className="mt-1 text-sm leading-relaxed text-[var(--muted-foreground-accessible)]">{u.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section id="trust-center" className={section} aria-labelledby="trust">
        <h2 id="trust" className={h2}>Trust Center</h2>
        <h3 className="mt-4 text-base font-semibold">Security information</h3>
        <ul className="mt-2 list-disc space-y-3 pl-5 text-base leading-relaxed text-muted-foreground">
          {SECURITY_POINTS.map((s) => <li key={s}>{s}</li>)}
        </ul>
        <h3 className="mt-6 text-base font-semibold">Limitations</h3>
        <ul className="mt-2 list-disc space-y-3 pl-5 text-base leading-relaxed text-muted-foreground">
          {LIMITATIONS.map((l) => <li key={l}>{l}</li>)}
        </ul>
      </section>

      <section id="documentation" className={section} aria-labelledby="docs">
        <h2 id="docs" className={h2}>Documentation</h2>
        <p className="mt-4 text-base leading-relaxed text-muted-foreground">
          {DOCS_STATUS_TEXT}
        </p>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-base leading-relaxed text-muted-foreground">
          <li><a href={GETTING_STARTED_URL} target="_blank" rel="noopener noreferrer" className="text-[var(--primary-text)] underline hover:no-underline">Getting Started guide<span className="sr-only"> (opens in a new tab)</span></a></li>
          <li><a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="text-[var(--primary-text)] underline hover:no-underline">Documentation and Trust Center<span className="sr-only"> (opens in a new tab)</span></a></li>
        </ul>
      </section>

      <section id="support" className={section} aria-labelledby="support-h">
        <h2 id="support-h" className={h2}>Support</h2>
        <p className="mt-4 text-base leading-relaxed text-muted-foreground">
          Support is available through the{" "}
          <MarketplaceLink location="lower" href={MARKETPLACE_URL} target="_blank" rel="noopener noreferrer" className="text-[var(--primary-text)] underline hover:no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-text)]">
            Atlassian Marketplace listing<span className="sr-only"> (opens in a new tab)</span>
          </MarketplaceLink>
          .
        </p>
      </section>

      <section className={section} aria-labelledby="faq">
        <h2 id="faq" className={h2}>Frequently asked questions</h2>
        <dl className="mt-4 space-y-5">
          {FAQ.map((f) => (
            <div key={f.q}>
              <dt className="text-base font-semibold">{f.q}</dt>
              <dd className="mt-1 text-sm leading-relaxed text-[var(--muted-foreground-accessible)]">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="mt-14 rounded-lg border border-border bg-card p-6 text-card-foreground" aria-labelledby="next">
        <h2 id="next" className={h2}>Get FirstTry Evidence</h2>
        <p className="mt-2 text-sm text-[var(--muted-foreground-accessible)]">Install it from the Atlassian Marketplace.</p>
        <div className="mt-4"><Cta location="lower" /></div>
      </section>
    </main>
  );
}
