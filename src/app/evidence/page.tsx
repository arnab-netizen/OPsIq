import type { Metadata } from "next";
import { PublicSiteHeader } from "@/components/landing/PublicSiteHeader";
import { PublicSiteFooter } from "@/components/landing/PublicSiteFooter";
import { EvidencePageViewTracker, MarketplaceCta } from "@/components/evidence/EvidenceTracking";
import { PRIMARY_CTA_CLASS } from "@/components/landing/cta-styles";
import { DEFAULT_SOCIAL_IMAGE, serializeJsonLd } from "@/services/resources/resource-seo";
import { SITE_URL, absoluteUrl } from "@/lib/site";
import {
  ATLASSIAN_KB_URL,
  DOCS_STATUS_TEXT,
  EVIDENCE_DESCRIPTION,
  EVIDENCE_PATH,
  EVIDENCE_TITLE,
  FAQ,
  HOSTING_NOTE,
  LIMITATIONS,
  MARKETPLACE_NAME_NOTE,
  MARKETPLACE_URL,
  PROBLEM_POINTS,
  SECURITY_POINTS,
  SHIPPED_TODAY,
  STANDALONE_STATEMENT,
  TAGLINE,
  UNRELEASED_FEATURE,
  USE_CASES,
} from "@/services/public-site/evidence-content";

/** Same site image file as before; only the alt text is page-specific and describes what the image actually shows. */
export const EVIDENCE_SOCIAL_IMAGE = {
  ...DEFAULT_SOCIAL_IMAGE,
  alt: "OpsIQ site social card with the wordmark and the headline \"Diagnose your business. Know your next move,\" shown when the FirstTry Evidence page for Jira Cloud is shared.",
} as const;

// Title is 60 characters or fewer so search results do not truncate it.
export const metadata: Metadata = {
  title: EVIDENCE_TITLE,
  description: EVIDENCE_DESCRIPTION,
  alternates: { canonical: absoluteUrl(EVIDENCE_PATH) },
  openGraph: {
    title: EVIDENCE_TITLE,
    description: EVIDENCE_DESCRIPTION,
    url: absoluteUrl(EVIDENCE_PATH),
    type: "website",
    siteName: "OpsIQ",
    images: [EVIDENCE_SOCIAL_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: EVIDENCE_TITLE,
    description: EVIDENCE_DESCRIPTION,
    images: [{ url: EVIDENCE_SOCIAL_IMAGE.url, alt: EVIDENCE_SOCIAL_IMAGE.alt }],
  },
};

/** WebPage plus the hosting-site Organization. `about` is a plain Thing (no SoftwareApplication, rating, review, offer or installation data). */
export const EVIDENCE_JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", "@id": `${SITE_URL}/#organization`, name: "OpsIQ", url: SITE_URL },
    {
      "@type": "WebPage",
      "@id": `${absoluteUrl(EVIDENCE_PATH)}#webpage`,
      url: absoluteUrl(EVIDENCE_PATH),
      name: EVIDENCE_TITLE,
      description: EVIDENCE_DESCRIPTION,
      isPartOf: { "@type": "WebSite", name: "OpsIQ", url: SITE_URL },
      publisher: { "@id": `${SITE_URL}/#organization` },
      about: { "@type": "Thing", name: "FirstTry Evidence", url: MARKETPLACE_URL },
    },
  ],
};

/** Evidence page only: darker blue in dark mode so white text reaches >= 4.5:1 (the shared token is 3.67:1 there). The shared PRIMARY_CTA_CLASS is unchanged. */
export const EVIDENCE_CTA_CLASS = `${PRIMARY_CTA_CLASS} dark:bg-[#2563eb] dark:hover:bg-[#1d4ed8]`;

const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-text)]";
const link = `text-[var(--primary-text)] underline hover:no-underline ${ring}`;
const h2 = "font-display text-2xl font-bold tracking-tight";

function Badge({ children }: { children: React.ReactNode }) {
  return <span className="inline-block rounded-full border border-border bg-muted px-3 py-1 text-xs font-medium text-[var(--muted-foreground-accessible)]">{children}</span>;
}

function Cta({ location }: { location: "hero" | "lower" }) {
  return (
    <MarketplaceCta location={location} href={MARKETPLACE_URL} target="_blank" rel="noopener noreferrer" className={EVIDENCE_CTA_CLASS}>
      View on Atlassian Marketplace<span className="sr-only"> (opens in a new tab)</span>
    </MarketplaceCta>
  );
}

export default function EvidencePage() {
  return (
    <main id="main" className="flex min-h-screen flex-col bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(EVIDENCE_JSON_LD) }} />
      <EvidencePageViewTracker />
      <PublicSiteHeader current="evidence" />
      <div className="mx-auto w-full max-w-4xl flex-1 px-6 py-10 break-words">
        <section aria-labelledby="evidence-h1">
          <p className="text-sm font-medium text-[var(--primary-text)]">FirstTry Evidence &middot; Audit Evidence for Jira</p>
          <h1 id="evidence-h1" className="font-display mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{TAGLINE}</h1>
          <p className="mt-3 text-lg text-muted-foreground">A Jira Cloud app that creates read-only evidence snapshots with content digests.</p>
          <p className="mt-3 max-w-2xl text-base font-medium">{STANDALONE_STATEMENT}</p>
          <div className="mt-6 flex flex-wrap items-center gap-4">
            <Cta location="hero" />
          </div>
          <p className="mt-3 max-w-2xl text-sm text-muted-foreground">{MARKETPLACE_NAME_NOTE} Price: Free, as listed.</p>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{HOSTING_NOTE}</p>
        </section>

        <section className="mt-12" aria-labelledby="problem">
          <h2 id="problem" className={h2}>The problem</h2>
          <ul className="mt-4 list-disc space-y-3 pl-5 text-base leading-relaxed text-muted-foreground">
            {PROBLEM_POINTS.map((p) => <li key={p}>{p}</li>)}
          </ul>
          <p className="mt-4 text-sm">
            <a href={ATLASSIAN_KB_URL} target="_blank" rel="noopener noreferrer" className={link}>
              Atlassian knowledge base: find group usage in permission schemes<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
        </section>

        <section className="mt-12" aria-labelledby="shipped">
          <h2 id="shipped" className={h2}>What ships today</h2>
          <ul className="mt-4 grid gap-4 sm:grid-cols-2">
            {SHIPPED_TODAY.map((i) => (
              <li key={i.title} className="rounded-lg border border-border bg-card p-5 text-card-foreground">
                <h3 className="text-lg font-semibold">{i.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{i.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-12" aria-labelledby="unreleased">
          <h2 id="unreleased" className={h2}>Not yet released</h2>
          <div className="mt-4 rounded-lg border border-dashed border-border bg-card p-5 text-card-foreground">
            <Badge>{UNRELEASED_FEATURE.label}</Badge>
            <h3 className="mt-3 text-lg font-semibold">{UNRELEASED_FEATURE.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{UNRELEASED_FEATURE.text}</p>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
              {UNRELEASED_FEATURE.caveats.map((c) => <li key={c}>{c}</li>)}
            </ul>
          </div>
        </section>

        <section className="mt-12" aria-labelledby="use-cases">
          <h2 id="use-cases" className={h2}>What it is meant to help with</h2>
          <ul className="mt-4 space-y-4">
            {USE_CASES.map((u) => (
              <li key={u.title}>
                <h3 className="text-base font-semibold">{u.title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{u.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-12" aria-labelledby="limits">
          <h2 id="limits" className={h2}>Limitations</h2>
          <ul className="mt-4 list-disc space-y-3 pl-5 text-base leading-relaxed text-muted-foreground">
            {LIMITATIONS.map((l) => <li key={l}>{l}</li>)}
          </ul>
        </section>

        <section className="mt-12" aria-labelledby="security">
          <h2 id="security" className={h2}>Security information</h2>
          <ul className="mt-4 list-disc space-y-3 pl-5 text-base leading-relaxed text-muted-foreground">
            {SECURITY_POINTS.map((s) => <li key={s}>{s}</li>)}
          </ul>
        </section>

        <section className="mt-12" aria-labelledby="docs">
          <h2 id="docs" className={h2}>Documentation</h2>
          <p className="mt-4 text-base leading-relaxed text-muted-foreground">
            {DOCS_STATUS_TEXT} <Badge>Being set up</Badge>
          </p>
          <p className="mt-2 text-sm text-muted-foreground">Support is available through the Atlassian Marketplace listing.</p>
        </section>

        <section className="mt-12" aria-labelledby="faq">
          <h2 id="faq" className={h2}>Frequently asked questions</h2>
          <dl className="mt-4 space-y-5">
            {FAQ.map((f) => (
              <div key={f.q}>
                <dt className="text-base font-semibold">{f.q}</dt>
                <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">{f.a}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mt-12 rounded-lg border border-border bg-card p-6 text-card-foreground" aria-labelledby="next">
          <h2 id="next" className={h2}>See the listing</h2>
          <p className="mt-2 text-sm text-muted-foreground">{MARKETPLACE_NAME_NOTE}</p>
          <div className="mt-4"><Cta location="lower" /></div>
        </section>
      </div>
      <PublicSiteFooter hideSupportEmail hideBetaNote />
    </main>
  );
}
