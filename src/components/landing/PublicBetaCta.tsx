"use client";

/**
 * The public primary call to action, by admission kind (see src/domain/beta/public-presentation.ts):
 *  - OPEN_BETA: a plain link to /signup ("Start free").
 *  - INVITE_ONLY / WAITLIST: the existing request-access flow (POST /api/beta-requests), which also renders a plain
 *    link to /beta when JavaScript is unavailable.
 *  - CLOSED / unresolved (not yet known, failed, timed out, invalid): a plain link to the server-rendered /beta page
 *    ("Check beta access"), which works without JavaScript.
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
  if (presentation.openRegistration) {
    return (
      <PublicLink
        href="/signup"
        className={triggerClassName}
        data-testid="start-free-cta"
        onClick={() => reportAnonymousProductEvent("public_start_free_clicked")}
      >
        {presentation.primaryCtaLabel}
      </PublicLink>
    );
  }
  if (presentation.requestFlow) {
    return <BetaAccessCta triggerClassName={triggerClassName} triggerLabel={presentation.primaryCtaLabel} fallbackHref={presentation.primaryCtaHref} />;
  }
  return (
    <PublicLink href={presentation.primaryCtaHref} className={triggerClassName} data-testid="check-beta-access-cta">
      {presentation.primaryCtaLabel}
    </PublicLink>
  );
}

/**
 * Text that differs by admission mode (e.g. "invite-only beta" vs "beta"). Display only; same fallback rules.
 * `field` is a plain string key, not a function: this component is rendered from Server Components, and
 * functions cannot cross the server/client boundary.
 */
export type PublicBetaTextField = "heroBadge" | "supportingCopy" | "offerDescription" | "aboutSentence" | "resourceLine" | "betaPhrase" | "betaNoticeHeading";

export function PublicBetaText({ field, initialMode = null }: { field: PublicBetaTextField; initialMode?: string | null }) {
  return <>{presentationForAdmissionMode(usePublicAdmissionMode(initialMode))[field]}</>;
}

/**
 * Renders `open` under OPEN_BETA, `invite` under INVITE_ONLY, `waitlist` under WAITLIST (defaults to `invite`: both are a
 * request-access flow), `closed` under CLOSED
 * (defaults to `neutral`) and `neutral` for everything else (initial render, fetch failure, timeout, invalid value).
 * `neutral` is required on purpose: a caller must write mode-neutral wording, because "unknown" must never be shown as
 * a specific mode. `initialMode` lets a server-rendered page pass down its already-resolved mode for the first paint.
 */
export function PublicBetaSwitch({
  open,
  invite,
  neutral,
  closed,
  waitlist,
  initialMode = null,
}: {
  open: React.ReactNode;
  invite: React.ReactNode;
  neutral: React.ReactNode;
  closed?: React.ReactNode;
  waitlist?: React.ReactNode;
  initialMode?: string | null;
}) {
  const { kind } = presentationForAdmissionMode(usePublicAdmissionMode(initialMode));
  if (kind === "OPEN_BETA") return <>{open}</>;
  if (kind === "INVITE_ONLY") return <>{invite}</>;
  if (kind === "WAITLIST") return <>{waitlist ?? invite}</>;
  if (kind === "CLOSED") return <>{closed ?? neutral}</>;
  return <>{neutral}</>;
}
