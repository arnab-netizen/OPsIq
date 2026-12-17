import type { ReactNode } from "react";

// One-time-link page: the page URL must never be sent as a referrer to anything it loads or links to.
export const metadata = { referrer: "no-referrer" as const };

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
