import Link from "next/link";

/**
 * Plain links to the public legal documents, shown on the account entry pages (/signup, /login) so a visitor can read
 * them before submitting personal information. Display only: it records no consent and changes no acceptance step —
 * the Terms, Privacy and Beta notices are still accepted by the existing post-verification flow. Plain anchors, so it
 * works without JavaScript.
 */
const LEGAL_LINKS = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/beta", label: "Beta notice" },
] as const;

export function PublicLegalLinks() {
  return (
    <nav aria-label="Legal documents" data-testid="public-legal-links" className="text-center text-xs text-muted-foreground">
      <ul className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
        {LEGAL_LINKS.map((l) => (
          <li key={l.href}>
            <Link href={l.href} className="inline-flex min-h-11 items-center text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
