"use client";

import { useEffect, type ComponentProps } from "react";
import { trackEvidenceEvent, type EvidenceLocation } from "@/lib/analytics/evidence-events";

/** Sends `evidence_page_view` once when the page mounts. Renders nothing. */
export function EvidencePageViewTracker() {
  useEffect(() => {
    trackEvidenceEvent("evidence_page_view");
  }, []);
  return null;
}

type AnchorProps = Omit<ComponentProps<"a">, "onClick">;

/**
 * Header navigation entry. A plain anchor on purpose: /evidence is a public page that is not Clarity-eligible, so a
 * link to it is a full-document navigation (see PublicLink / clarity-policy.ts).
 */
export function EvidenceNavLink({ location = "header", ...rest }: AnchorProps & { location?: EvidenceLocation }) {
  return <a {...rest} href="/evidence" onClick={() => trackEvidenceEvent("evidence_nav_click", location)} />;
}

/** External Marketplace call to action. */
export function MarketplaceCta({ location, ...rest }: AnchorProps & { location: EvidenceLocation }) {
  return <a {...rest} onClick={() => trackEvidenceEvent("evidence_cta_marketplace_click", location)} />;
}
