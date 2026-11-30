import Image from "next/image";
import { PublicLink } from "@/components/navigation/PublicLink";
import { PublicBetaCta } from "@/components/landing/PublicBetaCta";
import { EvidenceNavLink } from "@/components/evidence/EvidenceTracking";

/**
 * Shared header for every logged-out public page (homepage, /about, ...) so the brand
 * treatment and primary nav (Sign in / Request beta access) stay identical across all of them,
 * not re-implemented per page.
 */
export function PublicSiteHeader({ admissionMode = null, current = null }: { admissionMode?: string | null; current?: "evidence" | null } = {}) {
  return (
    <header className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-y-2 px-6 py-6">
      <PublicLink href="/" className="shrink-0">
        <Image src="/opsiq-logo.png" alt="OpsIQ home" width={1864} height={541} priority className="h-9 w-auto" />
      </PublicLink>
      <nav aria-label="Primary" className="flex min-w-0 flex-wrap items-center justify-end gap-x-3">
        <PublicLink href="/tools" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground hover:underline">Calculators</PublicLink>
        <EvidenceNavLink
          location="header"
          aria-current={current === "evidence" ? "page" : undefined}
          className={`inline-flex min-h-11 items-center text-sm hover:text-foreground hover:underline ${current === "evidence" ? "font-medium text-foreground underline" : "text-muted-foreground"}`}
        >
          Evidence
        </EvidenceNavLink>
        <PublicLink href="/login" className="inline-flex min-h-11 items-center text-sm text-muted-foreground hover:text-foreground hover:underline">
          Sign in
        </PublicLink>
        <PublicBetaCta triggerClassName="inline-flex min-h-11 items-center border-0 bg-transparent px-1 text-sm font-medium text-[var(--primary-text)] hover:underline" initialMode={admissionMode} />
      </nav>
    </header>
  );
}
