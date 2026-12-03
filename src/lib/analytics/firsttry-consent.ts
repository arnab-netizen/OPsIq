import { parseAnalyticsConsent, type AnalyticsConsent } from "@/lib/analytics/clarity-policy";

/**
 * Consent for the independent FirstTry Evidence product page. It is deliberately a different key from the OpsIQ
 * analytics choice (CLARITY_CONSENT_STORAGE_KEY): a choice made on OpsIQ pages never enables measurement on the
 * product page, and a choice made on the product page never enables OpsIQ analytics or OpsIQ acquisition attribution.
 * Only the word "granted" or "denied" is stored. No stored choice means no measurement.
 */
export const FIRSTTRY_CONSENT_STORAGE_KEY = "firsttry_evidence_analytics_consent_v1";
export const FIRSTTRY_CONSENT_CHANGED_EVENT = "firsttry-evidence:analytics-consent-changed";

let memoryChoice: AnalyticsConsent | null = null;

export function readFirstTryConsent(): AnalyticsConsent | null {
  try {
    return parseAnalyticsConsent(window.localStorage.getItem(FIRSTTRY_CONSENT_STORAGE_KEY)) ?? memoryChoice;
  } catch {
    return memoryChoice; // storage blocked: a choice made in this page view still applies to it, nothing else does
  }
}

export function persistFirstTryConsent(value: AnalyticsConsent): void {
  memoryChoice = value;
  try {
    window.localStorage.setItem(FIRSTTRY_CONSENT_STORAGE_KEY, value);
  } catch {
    // Not persisted; the in-memory choice applies to this page view only.
  }
  window.dispatchEvent(new Event(FIRSTTRY_CONSENT_CHANGED_EVENT));
}

export function subscribeToFirstTryConsent(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(FIRSTTRY_CONSENT_CHANGED_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(FIRSTTRY_CONSENT_CHANGED_EVENT, onChange);
  };
}

/** Test helper only. */
export function resetFirstTryConsentMemory(): void {
  memoryChoice = null;
}
