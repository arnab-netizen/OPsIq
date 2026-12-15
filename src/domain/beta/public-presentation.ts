/**
 * Public-beta PRESENTATION — copy and call-to-action derived from the admission mode.
 *
 * This is display only. It is not an admission decision: POST /api/auth/signup re-checks admission
 * (canAdmitSignup, the single authority) on every request, and an unknown, failed or stale mode here falls
 * back to mode-neutral copy with a plain "Get started" link to /signup (an explicitly known non-open mode keeps the INVITE_ONLY wording and the request-access call to action). "Start free" is shown only when the
 * mode is OPEN_BETA; nothing in this file can open or close registration.
 */
import type { AdmissionMode } from "@/services/beta/platform-settings.service";

export interface PublicBetaPresentation {
  /** True only under OPEN_BETA: the primary call to action goes straight to /signup. */
  openRegistration: boolean;
  primaryCtaLabel: string;
  heroBadge: string;
  offerDescription: string;
  aboutSentence: string;
  resourceLine: string;
  /** "a controlled, invite-only beta" | "a free beta" — for legal/notice pages. */
  betaPhrase: string;
  betaNoticeHeading: string;
}

const INVITE_ONLY_PRESENTATION: PublicBetaPresentation = {
  openRegistration: false,
  primaryCtaLabel: "Request beta access",
  heroBadge: "Free controlled beta · no credit card · access by invitation",
  offerDescription: "Free invite-only beta, no credit card required",
  aboutSentence: "Currently free, in an invite-only controlled beta, no credit card required.",
  resourceLine: "Free during the invite-only beta, no credit card required.",
  betaPhrase: "a controlled, invite-only beta",
  betaNoticeHeading: "OpsIQ is in a controlled, invite-only beta",
};

const OPEN_BETA_PRESENTATION: PublicBetaPresentation = {
  openRegistration: true,
  primaryCtaLabel: "Start free",
  heroBadge: "Free beta · no credit card · sign up now",
  offerDescription: "Free beta, no credit card required",
  aboutSentence: "Currently free, in beta, no credit card required.",
  resourceLine: "Free during the beta, no credit card required.",
  betaPhrase: "a free beta",
  betaNoticeHeading: "OpsIQ is in beta",
};

/**
 * Mode not yet resolved (statically generated server HTML, first paint, or a failed lookup). The copy states
 * only what is true in every admission mode, so crawlers and no-JS visitors never see an admission claim that
 * the resolved page then contradicts. The call to action is a plain link to /signup, which re-checks admission server-side in
 * every mode (the server still decides every real signup); an explicitly known INVITE_ONLY/CLOSED/WAITLIST mode keeps its own copy.
 */
const UNRESOLVED_PRESENTATION: PublicBetaPresentation = {
  openRegistration: false,
  primaryCtaLabel: "Get started",
  heroBadge: "Free beta · no credit card required",
  offerDescription: "Free beta, no credit card required",
  aboutSentence: OPEN_BETA_PRESENTATION.aboutSentence,
  resourceLine: OPEN_BETA_PRESENTATION.resourceLine,
  betaPhrase: "a free beta with controlled access",
  betaNoticeHeading: "OpsIQ is in beta",
};

export function presentationForAdmissionMode(mode: AdmissionMode | string | null | undefined): PublicBetaPresentation {
  if (mode === "OPEN_BETA") return OPEN_BETA_PRESENTATION;
  if (mode == null) return UNRESOLVED_PRESENTATION;
  return INVITE_ONLY_PRESENTATION;
}
