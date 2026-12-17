import type { MetadataRoute } from "next";

const SITE_URL = "https://opsiq.solutions";

/**
 * Crawler policy (owner decision 2026-12-17). A crawler obeys only the most specific group that names it, so every
 * group repeats the shared exclusion list rather than relying on the `*` group. robots.txt is a crawl preference,
 * not an access control: private routes are protected by authentication and marked noindex in next.config.ts.
 *
 * Search / retrieval crawlers are allowed. Model-training crawlers GPTBot, ClaudeBot and CCBot are disallowed.
 * Google-Extended is deliberately retained (Gemini discoverability trade-off); it is not a Google Search signal.
 * Perplexity-User and Claude-User are user-triggered fetchers and are not obstructed.
 */
export const ROBOTS_EXCLUDED_PATHS = ["/api/"];

const ALLOWED_AGENTS = [
  "*",
  "Googlebot",
  "Bingbot",
  "OAI-SearchBot",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
];
const DISALLOWED_TRAINING_AGENTS = ["GPTBot", "ClaudeBot", "CCBot"];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      ...ALLOWED_AGENTS.map((userAgent) => ({ userAgent, allow: "/", disallow: ROBOTS_EXCLUDED_PATHS })),
      ...DISALLOWED_TRAINING_AGENTS.map((userAgent) => ({ userAgent, disallow: "/" })),
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
