import type { Metadata } from "next";
import { DEFAULT_SOCIAL_IMAGE } from "@/services/resources/resource-seo";
import { absoluteUrl } from "@/lib/site";

/**
 * Canonical + Open Graph + Twitter metadata for an indexable public page, built the same way as
 * buildToolMetadata (src/components/tools/agency/tool-metadata.ts). Metadata only: it never sets `robots`, so indexing
 * stays governed by next.config.ts (X-Robots-Tag) and robots.ts. Next.js does not inherit openGraph from the root
 * layout, so each public page must declare its own.
 */
export function buildPublicPageMetadata({ path, title, description }: { path: string; title: string; description: string }): Metadata {
  const url = absoluteUrl(path);
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, type: "website", siteName: "OpsIQ", images: [DEFAULT_SOCIAL_IMAGE] },
    twitter: { card: "summary_large_image", title, description, images: [{ url: DEFAULT_SOCIAL_IMAGE.url, alt: DEFAULT_SOCIAL_IMAGE.alt }] },
  };
}

/** Self-referencing canonical only, for account-utility pages that stay noindex (no social preview wanted). */
export function buildCanonicalOnlyMetadata({ path, title }: { path: string; title: string }): Metadata {
  return { title, alternates: { canonical: absoluteUrl(path) } };
}
