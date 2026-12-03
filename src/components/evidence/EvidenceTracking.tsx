"use client";

import type { ComponentProps } from "react";
import { EVIDENCE_PATH } from "@/services/public-site/evidence-content";
import { trackEvidenceEvent, type EvidenceLocation } from "@/lib/analytics/evidence-events";

type AnchorProps = Omit<ComponentProps<"a">, "onClick">;

/**
 * OpsIQ-side link to the independent FirstTry Evidence product page. A plain anchor on purpose: the page is public but
 * not Clarity-eligible, so a link to it is a full-document navigation (see PublicLink / clarity-policy.ts).
 */
export function ProductLink({ location = "header", ...rest }: AnchorProps & { location?: EvidenceLocation }) {
  return <a {...rest} href={EVIDENCE_PATH} onClick={() => trackEvidenceEvent("evidence_nav_click", location)} />;
}
