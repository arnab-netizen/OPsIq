"use client";

/**
 * The public primary call to action. Under OPEN_BETA it is a plain link to /signup ("Start free"); while the mode
 * is unresolved (or the lookup failed) it is the same plain link labelled "Get started"; under a known INVITE_ONLY,
 * CLOSED or WAITLIST mode it is the existing request-access flow.
 * Display only — the server decides every real signup. `initialMode` lets a server-rendered page (the
 * homepage) render the right button on first paint; statically generated pages resolve it after mount.
 */
import { PublicLink } from "@/components/navigation/PublicLink";
import { BetaAccessCta } from "@/components/landing/BetaAccessCta";
import { usePublicAdmissionMode } from "@/lib/public-admission-client";
import { presentationForAdmissionMode } from "@/domain/beta/public-presentation";
import { reportAnonymousProductEvent } from "@/lib/analytics/product-event-client";

export function PublicBetaCta({ triggerClassName, initialMode = null }: { triggerClassName: string; initialMode?: string | null }) {
  const mode = usePublicAdmissionMode(initialMode);
  const presentation = presentationForAdmissionMode(mode);
  // Open registration, or mode not resolved yet (static server HTML, no JavaScript, slow or failed lookup): a
  // plain link to /signup. The link itself works without JavaScript; the /signup page is server-checked for every
  // mode (open form, invite-only form with a request-access pointer, or a "not open right now" notice), but its
  // form needs JavaScript to submit, so a visitor without JavaScript can reach the page, not complete signup.
  // The unresolved state never promises admission and never depends on the modal. Display only.
  if (presentation.openRegistration || mode == null) {
    return (
      <PublicLink
        href="/signup"
        className={triggerClassName}
        data-testid={presentation.openRegistration ? "start-free-cta" : "get-started-cta"}
        // Only the confirmed open-registration "Start free" button feeds the start-free count; the neutral "Get started"
        // link is not counted there, so the metric stays comparable. Arrival at /signup is measured by signup_started.
        onClick={presentation.openRegistration ? () => reportAnonymousProductEvent("public_start_free_clicked") : undefined}
      >
        {presentation.primaryCtaLabel}
      </PublicLink>
    );
  }
  return <BetaAccessCta triggerClassName={triggerClassName} />;
}

/**
 * Text that differs by admission mode (e.g. "invite-only beta" vs "beta"). Display only; same fallback rules.
 * `field` is a plain string key, not a function: this component is rendered from Server Components, and
 * functions cannot cross the server/client boundary.
 */
export type PublicBetaTextField = "heroBadge" | "offerDescription" | "aboutSentence" | "resourceLine" | "betaPhrase" | "betaNoticeHeading";

export function PublicBetaText({ field, initialMode = null }: { field: PublicBetaTextField; initialMode?: string | null }) {
  return <>{presentationForAdmissionMode(usePublicAdmissionMode(initialMode))[field]}</>;
}

/**
 * Renders `open` under OPEN_BETA and `invite` otherwise (initial render, INVITE_ONLY, CLOSED, WAITLIST, fetch
 * failure). `initialMode` lets a server-rendered page pass down its already-resolved mode for the first
 * paint, exactly like PublicBetaCta/PublicBetaText above — omitted, it behaves exactly as before.
 */
export function PublicBetaSwitch({
  open,
  invite,
  initialMode = null,
}: {
  open: React.ReactNode;
  invite: React.ReactNode;
  initialMode?: string | null;
}) {
  return <>{presentationForAdmissionMode(usePublicAdmissionMode(initialMode)).openRegistration ? open : invite}</>;
}
