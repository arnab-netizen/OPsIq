import type { Metadata } from "next";
import { buildCanonicalOnlyMetadata } from "@/lib/public-page-metadata";

// Account utility page: marked noindex in next.config.ts (X-Robots-Tag); the title only makes the tab and history entry distinct.
export const metadata: Metadata = buildCanonicalOnlyMetadata({ path: "/login", title: "Sign in | OpsIQ" });

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
