import type { MetadataRoute } from "next";

/**
 * Web app manifest: lets a browser offer "Add to home screen" for the already-public marketing/app origin.
 * Installability metadata only — there is no service worker, offline mode or push in this change.
 * start_url is the public landing page; authentication and admission are enforced by the existing routes.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "OpsIQ",
    short_name: "OpsIQ",
    description: "OpsIQ helps business owners see how their business is doing, what needs attention, and what to do next.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#0b1437",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
