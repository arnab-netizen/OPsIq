import Link from "next/link";
import { FirstTryWordmark } from "./FirstTryWordmark";
import { AnalyticsPreferences, MarketplaceLink } from "./FirstTryTracking";
import { PRODUCT_NAV } from "./FirstTryHeader";
import { HOSTING_NOTE, MARKETPLACE_URL, TRADEMARK_NOTE } from "@/services/public-site/evidence-content";

const link = "inline-flex min-h-11 items-center text-sm text-[var(--primary-text)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-text)]";

/** The FirstTry Evidence footer: its own product links, a concise hosting statement and a discreet way back to OpsIQ. No OpsIQ feature links. */
export function FirstTryFooter() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto w-full max-w-6xl px-6 py-8">
        <FirstTryWordmark />
        <nav aria-label="FirstTry Evidence footer" className="mt-3 flex flex-wrap items-center gap-x-5">
          {PRODUCT_NAV.map((i) => (
            <a key={i.href} href={i.href} className={link}>{i.label}</a>
          ))}
          <MarketplaceLink location="footer" href={MARKETPLACE_URL} target="_blank" rel="noopener noreferrer" className={link}>
            Atlassian Marketplace<span className="sr-only"> (opens in a new tab)</span>
          </MarketplaceLink>
          <a href="/privacy" className={link}>Website privacy notice</a>
        </nav>
        <p className="mt-4 text-sm text-[var(--muted-foreground-accessible)]">{HOSTING_NOTE}</p>
        <p className="mt-1 text-sm text-[var(--muted-foreground-accessible)]">{TRADEMARK_NOTE}</p>
        <AnalyticsPreferences />
        <p className="mt-2">
          <Link href="/" className="inline-flex min-h-11 items-center text-xs text-[var(--muted-foreground-accessible)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-text)]">
            <span aria-hidden="true">&larr;&nbsp;</span>Back to OpsIQ
          </Link>
        </p>
      </div>
    </footer>
  );
}
