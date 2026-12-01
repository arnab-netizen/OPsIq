"use client";

import type { ComponentProps } from "react";
import { trackEvidenceEvent, type EvidenceLocation } from "@/lib/analytics/evidence-events";

type AnchorProps = Omit<ComponentProps<"a">, "onClick">;

/** External Marketplace call to action (product-specific `evidence_cta_marketplace_click`, consent-gated). */
export function MarketplaceLink({ location, ...rest }: AnchorProps & { location: EvidenceLocation }) {
  return <a {...rest} onClick={() => trackEvidenceEvent("evidence_cta_marketplace_click", location)} />;
}
