import { track } from "@vercel/analytics";
import { CLARITY_CONSENT_STORAGE_KEY, parseAnalyticsConsent } from "@/lib/analytics/clarity-policy";
import { readFirstTryConsent } from "@/lib/analytics/firsttry-consent";

/**
 * Funnel events for the public /evidence page (FirstTry Evidence). Event names keep the `evidence_*` prefix on purpose: they are product-neutral and renaming them would split existing dashboards. Same privacy shape as the calculator and /agency events:
 * - the only event names are the three below;
 * - the only property is `location`, one of a fixed list; nothing visitor-supplied can be passed in;
 * - events go through the existing Vercel Web Analytics client (mounted on the production deployment only,
 *   with its `beforeSend` URL filter), and are additionally sent only when the visitor stored an explicit
 *   "granted" analytics choice (the same localStorage choice the Clarity consent control writes). No choice means no event.
 */
export const EVIDENCE_EVENT_NAMES = ["evidence_page_view", "evidence_cta_marketplace_click", "evidence_nav_click"] as const;
export type EvidenceEventName = (typeof EVIDENCE_EVENT_NAMES)[number];

export const EVIDENCE_LOCATIONS = ["header", "hero", "lower", "footer"] as const;
export type EvidenceLocation = (typeof EVIDENCE_LOCATIONS)[number];

export type EvidenceEventPayload = { name: EvidenceEventName; props?: { location: EvidenceLocation } };

/** Pure: the exact payload that would be sent, or null when anything is outside the allowlists. */
export function buildEvidenceEventPayload(name: string, location?: string): EvidenceEventPayload | null {
  if (!(EVIDENCE_EVENT_NAMES as ReadonlyArray<string>).includes(name)) return null;
  if (name === "evidence_page_view") return { name };
  if (!(EVIDENCE_LOCATIONS as ReadonlyArray<string>).includes(location ?? "")) return null;
  return { name: name as EvidenceEventName, props: { location: location as EvidenceLocation } };
}

/**
 * Where the event happens decides whose consent applies:
 * - "opsiq": the link on OpsIQ's own pages. The visitor's OpsIQ analytics choice applies.
 * - "product": the FirstTry Evidence page. Only the product's own choice (firsttry-consent.ts) applies; an OpsIQ choice never does.
 */
export type EvidenceEventScope = "opsiq" | "product";

/** Opt-in: events are sent only when the visitor stored an explicit "granted" choice. No stored choice, "denied", an unreadable value or unavailable storage all mean no event. */
export function analyticsGranted(scope: EvidenceEventScope = "opsiq"): boolean {
  try {
    if (scope === "product") return readFirstTryConsent() === "granted";
    return parseAnalyticsConsent(window.localStorage.getItem(CLARITY_CONSENT_STORAGE_KEY)) === "granted";
  } catch {
    return false;
  }
}

let pageViewSent = false;

/** Test helper only. */
export function resetEvidenceEventDedupe(): void {
  pageViewSent = false;
}

export function trackEvidenceEvent(name: EvidenceEventName, location?: EvidenceLocation, scope: EvidenceEventScope = "opsiq"): boolean {
  try {
    const payload = buildEvidenceEventPayload(name, location);
    if (!payload || !analyticsGranted(scope)) return false;
    if (name === "evidence_page_view") {
      if (pageViewSent) return false;
      pageViewSent = true;
    }
    if (payload.props) track(payload.name, payload.props);
    else track(payload.name);
    return true;
  } catch {
    // Analytics must never affect the page.
    return false;
  }
}
