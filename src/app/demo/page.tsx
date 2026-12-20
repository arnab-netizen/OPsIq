import type { Metadata } from "next";
import Image from "next/image";
import { PublicLink } from "@/components/navigation/PublicLink";
import { PublicBetaCta } from "@/components/landing/PublicBetaCta";
import { PublicSiteHeader } from "@/components/landing/PublicSiteHeader";
import { PublicSiteFooter } from "@/components/landing/PublicSiteFooter";
import { DEFAULT_SOCIAL_IMAGE } from "@/services/resources/resource-seo";
import { absoluteUrl } from "@/lib/site";
import { AVAILABILITY_LEGEND } from "@/domain/website/capability-availability";
import { DEMO_BUSINESS_LABEL, DEMO_STEPS, demoStepCapabilityStatuses } from "@/domain/website/product-demo";

const PATH = "/demo";
const TITLE = "OpsIQ Product Walkthrough: Real Screens, Example Business";
const DESCRIPTION =
  "See the OpsIQ cycle on real product screens with a fictional business: information, diagnosis, evidence, priority, execution, verification, outcome. No sign-up.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: absoluteUrl(PATH) },
  openGraph: { title: TITLE, description: DESCRIPTION, url: absoluteUrl(PATH), type: "website", siteName: "OpsIQ", images: [DEFAULT_SOCIAL_IMAGE] },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [DEFAULT_SOCIAL_IMAGE.url] },
};

const STATUS_STYLE = {
  available: "border-emerald-700/40 text-emerald-900 dark:text-emerald-200",
  preview: "border-amber-700/40 text-amber-900 dark:text-amber-200",
  development: "border-border text-foreground",
} as const;

export default function DemoPage() {
  return (
    <main className="flex min-h-screen flex-col bg-background text-foreground">
      <PublicSiteHeader />
      <div className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6" data-testid="product-demo">
        <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">See the OpsIQ cycle on real screens</h1>
        <p className="mt-3 max-w-3xl text-base text-muted-foreground">
          Seven connected steps, from the numbers a business owner enters to what happened afterwards. No account is needed to read this page.
        </p>
        <p className="mt-4 max-w-3xl rounded-lg border border-border bg-muted p-3 text-sm text-foreground" data-testid="demo-fictional-notice">
          <strong>Fictional data.</strong> Every screen is a real OpsIQ screen captured from a disposable test copy of the product that holds one
          invented business, {DEMO_BUSINESS_LABEL}, used by two synthetic local test identities (an owner and a manager). No customer data and no account details appear. Where a step could not be shown honestly, it says so.
        </p>

        <details className="mt-4 max-w-3xl rounded-lg border border-border p-3 text-sm" data-testid="demo-legend" open>
          <summary className="cursor-pointer font-medium">What the availability labels mean</summary>
          <dl className="mt-2 space-y-1 text-muted-foreground">
            {AVAILABILITY_LEGEND.map((l) => (
              <div key={l.label}><dt className="inline font-medium text-foreground">{l.label}: </dt><dd className="inline">{l.meaning}</dd></div>
            ))}
          </dl>
        </details>

        <ol className="mt-6 flex flex-wrap gap-2 text-sm" aria-label="The seven steps">
          {DEMO_STEPS.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} className="inline-flex min-h-11 items-center rounded-md border border-border px-3 hover:bg-muted">
                {s.number}. {s.title}
              </a>
            </li>
          ))}
        </ol>

        <div className="mt-10 space-y-12">
          {DEMO_STEPS.map((s) => (
            <section key={s.id} id={s.id} className="scroll-mt-20" data-testid={`demo-step-${s.number}`}>
              <p className="text-sm font-medium text-muted-foreground">Step {s.number} of {DEMO_STEPS.length}</p>
              <h2 className="font-display mt-1 text-2xl font-bold tracking-tight">{s.title}: {s.question}</h2>
              <ul className="mt-2 flex flex-wrap gap-2" aria-label="Availability of what this step shows">
                {demoStepCapabilityStatuses(s).map((c) => (
                  <li key={c.id} className={`rounded-full border px-3 py-1 text-xs font-medium ${STATUS_STYLE[c.status]}`} data-testid={`demo-status-${c.status}`}>
                    {c.title}: {c.label}
                  </li>
                ))}
              </ul>
              {s.demonstration === "partial" ? (
                <p className="mt-2 max-w-3xl text-sm text-foreground" data-testid="demo-partial">
                  <strong>Partially demonstrated.</strong> {s.partialNote}
                </p>
              ) : null}
              <p className="mt-3 max-w-3xl text-sm text-foreground">{s.statusNote}</p>
              {s.images && s.images.length > 0 ? (
                <div className="mt-4 space-y-6">
                  {s.images.map((img) => (
                    <figure key={img.src}>
                      <div className="overflow-hidden rounded-xl border border-border shadow-sm">
                        <Image src={img.src} alt={img.alt} width={img.width} height={img.height} sizes="(min-width: 1024px) 1024px, 100vw" quality={80} loading="lazy" className="h-auto w-full" />
                      </div>
                      <figcaption className="mt-2 text-xs text-muted-foreground">{img.caption ?? s.caption} Fictional demo data.</figcaption>
                    </figure>
                  ))}
                  {s.images.some((img) => img.caption) ? <p className="text-sm text-foreground">{s.caption}</p> : null}
                </div>
              ) : (
                <p className="mt-4 rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground" data-testid="demo-not-shown">
                  {s.caption}
                </p>
              )}
            </section>
          ))}
        </div>

        <section className="mt-14 rounded-xl border border-border p-5" data-testid="demo-scope">
          <h2 className="font-display text-xl font-bold tracking-tight">What this walkthrough is, and is not</h2>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
            It shows the shipped beta workspace for an owner running a small service business. OpsIQ is broader than these screens: the wider
            platform for consulting engagements and areas still in development is described on the{" "}
            <PublicLink href="/#platform" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">homepage capability map</PublicLink>.
            The example does not predict results for any real business.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <PublicBetaCta triggerClassName="inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground dark:bg-blue-700 dark:text-white" />
            <PublicLink href="/agency" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-5 text-sm font-medium hover:bg-muted">
              Try the free diagnostic
            </PublicLink>
          </div>
        </section>
      </div>
      <PublicSiteFooter />
    </main>
  );
}
