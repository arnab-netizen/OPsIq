import Image from "next/image";
import { PublicLink } from "@/components/navigation/PublicLink";
import { PublicBetaCta } from "@/components/landing/PublicBetaCta";
import { ProductLink } from "@/components/evidence/EvidenceTracking";

/**
 * Shared header for every logged-out public page (homepage, /about, ...) so the brand
 * treatment and primary nav (Sign in / Request beta access) stay identical across all of them,
 * not re-implemented per page.
 */
export function PublicSiteHeader({ admissionMode = null }: { admissionMode?: string | null } = {}) {
  return (
    <header className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-6">
      <PublicLink href="/" className="shrink-0">
        <Image src="/opsiq-logo.png" alt="OpsIQ home" width={1864} height={541} priority className="h-9 w-auto" />
      </PublicLink>
      <nav aria-label="Primary" className="flex min-w-0 flex-wrap items-center justify-end gap-x-3">
        <PublicLink href="/tools" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground hover:underline">Calculators</PublicLink>
        <PublicLink href="/login" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground hover:underline">
          Sign in
        </PublicLink>
        <PublicBetaCta triggerClassName="inline-flex min-h-11 items-center border-0 bg-transparent px-1 text-sm font-medium text-[var(--primary-text)] hover:underline" initialMode={admissionMode} />
      </nav>
      {/* A separate product area, not part of the OpsIQ feature navigation: its own landmark, a divider on desktop and a
          full-width "Other products" row on mobile. FirstTry Evidence is an independent Jira application. */}
      <nav aria-label="Other products" className="flex basis-full flex-wrap items-center gap-x-3 border-t border-border pt-2 sm:basis-auto sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
        <span className="text-xs font-medium uppercase tracking-wide text-[var(--muted-foreground-accessible)]">Other products</span>
        <ProductLink location="header" className="inline-flex min-h-11 flex-col justify-center text-sm leading-tight text-foreground hover:underline">
          <span className="font-medium">FirstTry Evidence</span>
          <span className="text-xs text-[var(--muted-foreground-accessible)]">Audit evidence for Jira</span>
        </ProductLink>
      </nav>
    </header>
  );
}
