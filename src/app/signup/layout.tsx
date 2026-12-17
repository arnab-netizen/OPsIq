import type { Metadata } from "next";

// Admission-neutral on purpose: the page itself resolves whether registration is open, invite-only or closed, and
// the server decides every real signup, so the description claims only what is true in every mode.
export const metadata: Metadata = {
  title: "Create an OpsIQ account (free beta) | OpsIQ",
  description:
    "OpsIQ is a free beta with no credit card required. Registration availability depends on the current beta access state; this page shows what applies now.",
  alternates: { canonical: "https://opsiq.solutions/signup" },
};

export default function SignupLayout({ children }: { children: React.ReactNode }) {
  return children;
}
