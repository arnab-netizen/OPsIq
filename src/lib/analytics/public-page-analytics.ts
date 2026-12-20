import { EVIDENCE_PATH } from "@/services/public-site/evidence-content";
import { PUBLIC_TOOL_PATHS } from "@/services/tools/agency/registry";

/**
 * Page-view analytics policy (Vercel Web Analytics) for OpsIQ's public,
 * logged-out acquisition surface only.
 *
 * `filterPublicPageView` is the Analytics component's `beforeSend` hook: it
 * drops every event whose path is not an allowlisted public page (the whole
 * signed-in product, admin, auth, and API surfaces are never reported) and
 * strips every query parameter except allowlisted utm_source/medium/campaign labels, plus any
 * fragment, before anything leaves the browser.
 *
 * The only custom events are the three /agency funnel counters in src/app/agency/agency-events.ts
 * (no form content, no properties other than a CTA position). Lead-level attribution remains the
 * beta-request record itself (src/lib/attribution/acquisition-attribution.ts).
 */

/** Exact public pages whose visits are counted. The calculator routes come from the registry so they cannot drift. */
const PUBLIC_EXACT_PATHS = new Set<string>([
  "/",
  "/about",
  "/beta",
  "/privacy",
  "/terms",
  "/resources",
  ...PUBLIC_TOOL_PATHS,
  "/agency",
  "/demo",
  EVIDENCE_PATH,
  // Acquisition-funnel pages (owner decision 2026-12-17). Pageview only: the URL is reduced to origin + path + allowlisted utm labels.
  // Token-bearing and account pages (/reset-password, /accept-invite, /verify-email, /resend-verification) stay excluded.
  "/signup",
  "/login",
  "/pricing",
]);

/**
 * Explicit allowlist of campaign labels (owner decision 2026-12-17: allowlist, not free text).
 * A utm_* pair survives only when its value is EXACTLY one of these closed labels (after lowercasing);
 * anything else is dropped, so a personal name, email, customer id, invite code, nested URL or any
 * other free text can never be reported even if it happens to look like a campaign tag.
 * utm_term and utm_content are free-text by nature (search phrases, creative ids) and are never reported.
 * Adding a label is a reviewed code change; the first-party attribution store
 * (src/lib/attribution/acquisition-attribution.ts) is unaffected and still records the raw tags on a submitted beta request.
 */
const UTM_ALLOWED_VALUES: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  utm_source: new Set([
    "direct", "google", "bing", "duckduckgo", "linkedin", "newsletter", "reddit", "twitter", "x", "facebook",
    "youtube", "producthunt", "github", "partner", "referral", "email", "perplexity", "chatgpt", "claude", "opsiq_site",
  ]),
  utm_medium: new Set(["organic", "cpc", "paid", "social", "email", "referral", "affiliate", "partner", "newsletter", "community", "resources"]),
  utm_campaign: new Set(["opsiq-beta", "beta-launch", "agency-diagnostic", "profit-vs-cash", "resources", "evidence", "pricing", "ft_resources"]),
});
export function isAllowedUtm(key: string, value: string): boolean {
  return UTM_ALLOWED_VALUES[key]?.has(value.trim().toLowerCase()) === true;
}

/** Public path prefixes whose sub-pages are counted (resource articles). */
const PUBLIC_PATH_PREFIXES = ["/resources/"];

export function isPublicAnalyticsPath(pathname: string): boolean {
  const normalized = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return PUBLIC_EXACT_PATHS.has(normalized) || PUBLIC_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Returns the URL to report for a page view, or null to send nothing.
 * Keeps origin + path + allowlisted utm_source/medium/campaign labels only.
 */
export function sanitizePublicPageViewUrl(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!isPublicAnalyticsPath(url.pathname)) return null;
  const kept = new URLSearchParams();
  url.searchParams.forEach((value, key) => {
    if (isAllowedUtm(key, value)) kept.append(key, value.trim().toLowerCase());
  });
  const query = kept.toString();
  return `${url.origin}${url.pathname}${query ? `?${query}` : ""}`;
}

export function filterPublicPageView<T extends { url: string }>(event: T): T | null {
  const url = sanitizePublicPageViewUrl(event.url);
  return url === null ? null : { ...event, url };
}

/**
 * Analytics is mounted only on the Vercel production deployment, and only
 * after Web Analytics has been enabled for the project (otherwise
 * /_vercel/insights/script.js is not served). Preview and local builds never
 * load the script, so they neither pollute production counts nor log a
 * failed script request.
 */
export function shouldMountPageAnalytics(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL_ENV === "production";
}
