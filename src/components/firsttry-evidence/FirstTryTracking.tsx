"use client";

import { useEffect, useState, useSyncExternalStore, type ComponentProps } from "react";
import { trackEvidenceEvent, type EvidenceLocation } from "@/lib/analytics/evidence-events";
import { persistFirstTryConsent, readFirstTryConsent, subscribeToFirstTryConsent } from "@/lib/analytics/firsttry-consent";

type AnchorProps = Omit<ComponentProps<"a">, "onClick">;

/** External Marketplace call to action. Counted only if the visitor allowed FirstTry Evidence analytics on this page. */
export function MarketplaceLink({ location, ...rest }: AnchorProps & { location: EvidenceLocation }) {
  return <a {...rest} onClick={() => trackEvidenceEvent("evidence_cta_marketplace_click", location, "product")} />;
}

/** Sends `evidence_page_view` once, and only once the visitor has allowed FirstTry Evidence analytics (now or earlier). */
export function ProductPageViewTracker() {
  const choice = useSyncExternalStore(subscribeToFirstTryConsent, readFirstTryConsent, () => null);
  useEffect(() => {
    if (choice === "granted") trackEvidenceEvent("evidence_page_view", undefined, "product");
  }, [choice]);
  return null;
}

/**
 * The visitor's way to give, change or withdraw consent on the product page itself. Nothing is measured until the
 * visitor chooses "Allow"; "Decline" and a later change back both work from here. Only the choice is stored.
 */
export function AnalyticsPreferences() {
  const choice = useSyncExternalStore(subscribeToFirstTryConsent, readFirstTryConsent, () => null);
  const [open, setOpen] = useState(false);
  const status = choice === "granted" ? "Allowed" : choice === "denied" ? "Declined" : "No choice yet (nothing is measured)";
  const button = "inline-flex min-h-11 items-center rounded-md border border-border px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-text)]";
  return (
    <div className="mt-2">
      <button type="button" aria-expanded={open} aria-controls="ft-analytics-panel" onClick={() => setOpen((v) => !v)} className={`${button} text-[var(--primary-text)] hover:underline`}>
        Analytics preferences
      </button>
      {open && (
        <div id="ft-analytics-panel" role="group" aria-label="FirstTry Evidence analytics preferences" className="mt-2 max-w-xl rounded-lg border border-border bg-card p-4 text-sm text-card-foreground">
          <p>FirstTry Evidence counts visits to this page and clicks on its Marketplace links only if you allow it. This choice applies to this page only and is separate from any OpsIQ choice. Nothing is measured until you choose.</p>
          <p className="mt-2" aria-live="polite">Current choice: <strong>{status}</strong></p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={button} aria-pressed={choice === "granted"} onClick={() => persistFirstTryConsent("granted")}>Allow</button>
            <button type="button" className={button} aria-pressed={choice === "denied"} onClick={() => persistFirstTryConsent("denied")}>Decline</button>
          </div>
        </div>
      )}
    </div>
  );
}
