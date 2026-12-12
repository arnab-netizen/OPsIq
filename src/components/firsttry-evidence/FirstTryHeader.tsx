import Link from "next/link";
import { FirstTryWordmark } from "./FirstTryWordmark";
import { MarketplaceLink } from "./FirstTryTracking";
import { EVIDENCE_PATH, MARKETPLACE_URL } from "@/services/public-site/evidence-content";

/** Product navigation. Every destination is a section of the page itself, so none can be dead; unavailable destinations state their status in place. */
export const PRODUCT_NAV: ReadonlyArray<{ label: string; href: string }> = [
  { label: "Overview", href: "#overview" },
  { label: "How it works", href: "#how-it-works" },
  { label: "Documentation", href: "#documentation" },
  { label: "Trust Center", href: "#trust-center" },
  { label: "Support", href: "#support" },
  { label: "Free resources", href: "/firsttry-evidence/resources" },
];

const link = "inline-flex min-h-11 items-center rounded px-1 text-sm text-muted-foreground hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-text)]";

/**
 * The FirstTry Evidence header. Its own wordmark and navigation; it carries no OpsIQ logo, calculators, sign-in,
 * sign-up or beta-access entries. The only OpsIQ reference is the discreet utility link above it.
 */
export function FirstTryHeader() {
  return (
    <header className="border-b border-border">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:outline focus:outline-2 focus:outline-[var(--primary-text)]">
        Skip to content
      </a>
      <div className="bg-muted">
        <div className="mx-auto flex w-full max-w-6xl justify-end px-6">
          <Link href="/" className="inline-flex min-h-11 items-center text-xs text-[var(--muted-foreground-accessible)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-text)]">
            <span aria-hidden="true">&larr;&nbsp;</span>Back to OpsIQ
          </Link>
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-1 px-6 py-3">
        <a href={EVIDENCE_PATH} className="inline-flex min-h-11 shrink-0 items-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-text)]" aria-label="FirstTry Evidence, audit evidence for Jira: overview">
          <FirstTryWordmark />
        </a>
        <nav aria-label="FirstTry Evidence" className="flex min-w-0 flex-wrap items-center gap-x-3">
          {PRODUCT_NAV.map((i) => (
            <a key={i.href} href={i.href} className={link}>{i.label}</a>
          ))}
          <MarketplaceLink location="header" href={MARKETPLACE_URL} target="_blank" rel="noopener noreferrer" className={`${link} font-medium text-[var(--primary-text)]`}>
            Atlassian Marketplace<span className="sr-only"> (opens in a new tab)</span>
          </MarketplaceLink>
        </nav>
      </div>
    </header>
  );
}
