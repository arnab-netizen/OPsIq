/**
 * Public-beta PRESENTATION — copy and call-to-action derived from the admission mode.
 *
 * This is display only. It is not an admission decision: POST /api/auth/signup re-checks admission
 * (canAdmitSignup, the single authority) on every request. Nothing in this file can open or close registration.
 *
 * Every raw value is first resolved to exactly one of five kinds (resolvePublicAdmissionKind). Only the four known
 * admission modes, matched exactly, get mode-specific wording. Anything else — null/undefined (not yet resolved,
 * failed lookup, timeout), an unknown string, a wrong-case string, a non-string — is UNRESOLVED and gets the
 * owner-approved mode-neutral wording, which claims neither open, invite-only, waitlisted nor closed. A value must
 * never be mapped to a stricter or looser mode than the one that is actually known.
 */
import type { AdmissionMode } from "@/services/beta/platform-settings.service";

/**
 * The four admission modes. Duplicated (not imported) because the server module that owns them pulls the database
 * client into the browser bundle; src/__tests__/beta/public-presentation-admission-kinds.test.ts pins this list to
 * ADMISSION_MODES so the two cannot drift apart.
 */
export const PUBLIC_ADMISSION_MODES = ["CLOSED", "WAITLIST", "INVITE_ONLY", "OPEN_BETA"] as const;

export type PublicAdmissionKind = AdmissionMode | "UNRESOLVED";

export function resolvePublicAdmissionKind(raw: unknown): PublicAdmissionKind {
  return typeof raw === "string" && (PUBLIC_ADMISSION_MODES as readonly string[]).includes(raw)
    ? (raw as AdmissionMode)
    : "UNRESOLVED";
}

export interface PublicBetaPresentation {
  kind: PublicAdmissionKind;
  /** True only under OPEN_BETA: the primary call to action goes straight to /signup. */
  openRegistration: boolean;
  /** True when the existing request-access flow (POST /api/beta-requests) is what the server accepts: INVITE_ONLY, WAITLIST. */
  requestFlow: boolean;
  primaryCtaLabel: string;
  /**
   * Where the primary call to action navigates when it is a link (always for OPEN_BETA, CLOSED and UNRESOLVED; as the
   * no-JavaScript fallback for the request flow). /beta is server-rendered, so it works without JavaScript.
   */
  primaryCtaHref: string;
  heroBadge: string;
  /** One short supporting sentence shown with the primary call to action. */
  supportingCopy: string;
  offerDescription: string;
  aboutSentence: string;
  resourceLine: string;
  /** "a controlled, invite-only beta" | "a free beta" — for legal/notice pages. */
  betaPhrase: string;
  betaNoticeHeading: string;
}

const OPEN_BETA_PRESENTATION: PublicBetaPresentation = {
  kind: "OPEN_BETA",
  openRegistration: true,
  requestFlow: false,
  primaryCtaLabel: "Start free",
  primaryCtaHref: "/signup",
  heroBadge: "Free beta · no credit card · sign up now",
  supportingCopy: "Create a free account, enter a few numbers and get your first read.",
  offerDescription: "Free beta, no credit card required",
  aboutSentence: "Currently free, in beta, no credit card required.",
  resourceLine: "Free during the beta, no credit card required.",
  betaPhrase: "a free beta",
  betaNoticeHeading: "OpsIQ is in beta",
};

const INVITE_ONLY_PRESENTATION: PublicBetaPresentation = {
  kind: "INVITE_ONLY",
  openRegistration: false,
  requestFlow: true,
  primaryCtaLabel: "Request beta access",
  primaryCtaHref: "/beta",
  heroBadge: "Free controlled beta · no credit card · access by invitation",
  supportingCopy: "Access is by invitation. Request access and we will follow up by email.",
  offerDescription: "Free invite-only beta, no credit card required",
  aboutSentence: "Currently free, in an invite-only controlled beta, no credit card required.",
  resourceLine: "Free during the invite-only beta, no credit card required.",
  betaPhrase: "a controlled, invite-only beta",
  betaNoticeHeading: "OpsIQ is in a controlled, invite-only beta",
};

const WAITLIST_PRESENTATION: PublicBetaPresentation = {
  kind: "WAITLIST",
  openRegistration: false,
  requestFlow: true,
  primaryCtaLabel: "Request beta access",
  primaryCtaHref: "/beta",
  heroBadge: "Free beta · no credit card · waitlist",
  supportingCopy: "New sign-ups are on a waitlist. Request access and we will follow up by email.",
  offerDescription: "Free beta with a waitlist, no credit card required",
  aboutSentence: "Currently free, in a beta with a waitlist, no credit card required.",
  resourceLine: "Free during the beta (waitlist), no credit card required.",
  betaPhrase: "a free beta with a waitlist",
  betaNoticeHeading: "OpsIQ is in a beta with a waitlist",
};

const CLOSED_PRESENTATION: PublicBetaPresentation = {
  kind: "CLOSED",
  openRegistration: false,
  requestFlow: false,
  // Explicitly distinct from UNRESOLVED ("Check beta access"): the mode is KNOWN to be closed, so the label says so.
  // It stays a link to the server-rendered /beta page, which explains the state and the next step (sign in, or email).
  primaryCtaLabel: "Registration closed",
  primaryCtaHref: "/beta",
  heroBadge: "Free beta · no credit card · registration closed",
  supportingCopy: "Registration is closed to new sign-ups for now. Existing accounts can still sign in.",
  offerDescription: "Free beta (registration closed), no credit card required",
  aboutSentence: "Currently free, in beta with registration closed to new sign-ups, no credit card required.",
  resourceLine: "Free during the beta (registration closed), no credit card required.",
  betaPhrase: "a free beta that is currently closed to new sign-ups",
  betaNoticeHeading: "OpsIQ is in beta; registration is closed",
};

/**
 * Mode not resolved: statically generated server HTML, first paint, a failed or timed-out lookup, an invalid value.
 * Owner-approved mode-neutral wording (2026-12-18). The call to action is a plain link to the server-rendered /beta
 * page, so it works without JavaScript and claims nothing the resolved page could contradict.
 */
const UNRESOLVED_PRESENTATION: PublicBetaPresentation = {
  kind: "UNRESOLVED",
  openRegistration: false,
  requestFlow: false,
  primaryCtaLabel: "Check beta access",
  primaryCtaHref: "/beta",
  heroBadge: "Free beta · No credit card required",
  supportingCopy: "OpsIQ is currently in beta. Check the latest access options to get started.",
  offerDescription: "Free beta, no credit card required",
  aboutSentence: OPEN_BETA_PRESENTATION.aboutSentence,
  resourceLine: OPEN_BETA_PRESENTATION.resourceLine,
  betaPhrase: "a free beta",
  betaNoticeHeading: "OpsIQ is in beta",
};

const BY_KIND: Record<PublicAdmissionKind, PublicBetaPresentation> = {
  OPEN_BETA: OPEN_BETA_PRESENTATION,
  INVITE_ONLY: INVITE_ONLY_PRESENTATION,
  WAITLIST: WAITLIST_PRESENTATION,
  CLOSED: CLOSED_PRESENTATION,
  UNRESOLVED: UNRESOLVED_PRESENTATION,
};

export function presentationForAdmissionMode(mode: AdmissionMode | string | null | undefined): PublicBetaPresentation {
  return BY_KIND[resolvePublicAdmissionKind(mode)];
}
