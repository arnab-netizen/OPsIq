import Image from "next/image";
import Link from "next/link";
import { PublicLink } from "@/components/navigation/PublicLink";
import { PublicBetaCta } from "@/components/landing/PublicBetaCta";

/**
 * Shared header for every logged-out public page (homepage, /about, ...) so the brand
 * treatment and primary nav stay identical across all of them, not re-implemented per page.
 *
 * Logo: the approved geometry is unchanged. The wordmark is navy, which disappears on the dark theme background, so the
 * dark theme gets the same artwork with its navy parts recoloured light (opsiq-logo-on-dark.png); the blue parts are
 * identical. The theme switch is the site's own prefers-color-scheme media query (the `dark:` variant), no JavaScript.
 *
 * Navigation: the desktop row carries the product sections; below md the same links sit in a native <details> menu
 * (keyboard operable, no JavaScript). Sign in and the primary action stay visible at every width.
 */
const NAV_LINK =
  "inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground hover:underline";

export function PublicSiteHeader({ admissionMode = null }: { admissionMode?: string | null } = {}) {
  return (
    <header className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-2 gap-y-1 px-4 py-2 sm:px-6">
      <PublicLink href="/" className="inline-flex min-h-11 shrink-0 items-center">
        <Image src="/opsiq-logo.png" alt="OpsIQ home" width={1864} height={541} priority className="h-8 w-auto sm:h-9 dark:hidden" />
        <Image src="/opsiq-logo-on-dark.png" alt="OpsIQ home" width={1864} height={541} className="hidden h-8 w-auto sm:h-9 dark:block" />
      </PublicLink>
      <div className="flex min-w-0 items-center gap-x-3">
        <nav aria-label="Primary" className="hidden items-center gap-x-4 md:flex">
          <PublicLink href="/#how" className={NAV_LINK}>How it works</PublicLink>
          <PublicLink href="/#platform" className={NAV_LINK}>Platform</PublicLink>
          <PublicLink href="/demo" className={NAV_LINK}>Demo</PublicLink>
          <PublicLink href="/tools" className={NAV_LINK}>Calculators</PublicLink>
          <Link href="/resources" className={NAV_LINK}>Resources</Link>
          <PublicLink href="/pricing" className={NAV_LINK}>Pricing</PublicLink>
        </nav>
        <PublicLink href="/login" className={`${NAV_LINK} whitespace-nowrap`}>Sign in</PublicLink>
        <PublicBetaCta triggerClassName="hidden min-h-11 items-center whitespace-nowrap rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 dark:bg-blue-700 dark:text-white sm:inline-flex" initialMode={admissionMode} />
        <details className="relative md:hidden">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-md border border-border px-3 text-sm text-foreground [&::-webkit-details-marker]:hidden">
            Menu
          </summary>
          <nav aria-label="Site sections" className="absolute right-0 z-30 mt-1 flex w-56 max-w-[calc(100vw-2rem)] flex-col rounded-lg border border-border bg-background p-2 shadow-lg">
            <PublicLink href="/#how" className={`${NAV_LINK} px-2`}>How it works</PublicLink>
            <PublicLink href="/#platform" className={`${NAV_LINK} px-2`}>Platform</PublicLink>
            <PublicLink href="/demo" className={`${NAV_LINK} px-2`}>Product demo</PublicLink>
            <PublicLink href="/tools" className={`${NAV_LINK} px-2`}>Calculators</PublicLink>
            <Link href="/resources" className={`${NAV_LINK} px-2`}>Resources</Link>
            <PublicLink href="/pricing" className={`${NAV_LINK} px-2`}>Pricing</PublicLink>
            <PublicLink href="/agency" className={`${NAV_LINK} px-2`}>Free diagnostic</PublicLink>
          </nav>
        </details>
      </div>
    </header>
  );
}
