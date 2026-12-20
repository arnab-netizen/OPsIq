import Link from "next/link";
import { PublicLink } from "@/components/navigation/PublicLink";
import { PublicBetaText, PublicBetaSwitch } from "@/components/landing/PublicBetaCta";
import { getPublicAdmissionMode } from "@/services/beta/public-presentation.service";
import { CONTACT_EMAIL, CONTACT_MAILTO } from "@/lib/contact";
import { buildPublicPageMetadata } from "@/lib/public-page-metadata";

export const dynamic = "force-dynamic";

export const metadata = buildPublicPageMetadata({
  path: "/beta",
  title: "Beta Notice | OpsIQ",
  description: "What to expect from the OpsIQ beta.",
});

const POLICY_VERSION = "2026-09-17";

export default async function BetaNoticePage() {
  // Resolved server-side, exactly like the homepage (src/app/page.tsx), so this notice never
  // flashes the stricter INVITE_ONLY wording while the real mode is OPEN_BETA (or vice versa).
  const admissionMode = await getPublicAdmissionMode();
  return (
    <main className="mx-auto min-h-screen w-full max-w-2xl px-6 py-12 text-foreground">
      <PublicLink href="/" className="text-sm text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
        &larr; Back to OpsIQ
      </PublicLink>
      <h1 className="mt-6 text-3xl font-bold tracking-tight">Beta Notice</h1>
      <p className="mt-2 text-sm text-muted-foreground">Version {POLICY_VERSION}.</p>
      <p className="mt-2 rounded bg-muted p-3 text-xs text-foreground">
        This page is written in plain language by the OpsIQ team. It has{" "}
        <strong>not been reviewed by a lawyer</strong>.
      </p>

      <div className="mt-8 space-y-5 text-sm leading-relaxed text-muted-foreground">
        <section>
          <h2 className="font-semibold text-foreground"><PublicBetaText field="betaNoticeHeading" initialMode={admissionMode} /></h2>
          <p className="mt-1">
            <PublicBetaSwitch
              initialMode={admissionMode}
              open={
                <>
                  You can create an account at{" "}
                  <PublicLink href="/signup" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                    /signup
                  </PublicLink>
                  , subject to the beta&rsquo;s capacity limit. If registration is full or closed, the
                  signup page will say so.{" "}
                </>
              }
              invite={
                <>
                  Access currently requires an invitation. To ask for access, email{" "}
                  <a href={CONTACT_MAILTO} className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                    {CONTACT_EMAIL}
                  </a>, or use the request form on the{" "}
                  <PublicLink href="/" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                    homepage
                  </PublicLink>{" "}
                  (the form needs JavaScript; email works without it). Submitting a request does not guarantee access; we
                  follow up by email if you&rsquo;re selected. If you&rsquo;ve been invited, complete your account at{" "}
                  <PublicLink href="/signup" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                    /signup
                  </PublicLink>
                  .{" "}
                </>
              }
              waitlist={
                <>
                  New sign-ups are on a waitlist. To ask for a place, email{" "}
                  <a href={CONTACT_MAILTO} className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                    {CONTACT_EMAIL}
                  </a>, or use the request form on the{" "}
                  <PublicLink href="/" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                    homepage
                  </PublicLink>{" "}
                  (the form needs JavaScript; email works without it). Submitting a request does not guarantee a place; we
                  follow up by email as places open.{" "}
                </>
              }
              closed={
                <>
                  Registration is closed to new sign-ups for now. Existing accounts can still sign in. To ask about access, email{" "}
                  <a href={CONTACT_MAILTO} className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                    {CONTACT_EMAIL}
                  </a>
                  .{" "}
                </>
              }
              neutral={
                <>
                  Access options can change, and we could not confirm the current ones just now. To check, email{" "}
                  <a href={CONTACT_MAILTO} className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                    {CONTACT_EMAIL}
                  </a> or try the{" "}
                  <PublicLink href="/signup" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                    sign-up page
                  </PublicLink>{" "}
                  (it needs JavaScript; the server checks every sign-up).{" "}
                </>
              }
            />
            The product is real and functional, but it is still early: features may change,
            bugs exist, and we are actively improving it based on what beta users tell us.
          </p>
        </section>

        <section>
          <h2 className="font-semibold text-foreground">Free during beta, no billing</h2>
          <p className="mt-1">
            Beta access is completely free. Signing up never requires a payment method, and no
            paid entitlement is granted automatically. There are no external paying customers
            during this beta period.
          </p>
        </section>

        <section>
          <h2 className="font-semibold text-foreground">No guaranteed business outcomes</h2>
          <p className="mt-1">
            OpsIQ gives you a structured second opinion on your business — it does not guarantee
            any result, and you remain responsible for the decisions you make. See{" "}
            <Link href="/terms" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">Terms</Link>.
          </p>
        </section>

        <section>
          <h2 className="font-semibold text-foreground">What data belongs in OpsIQ</h2>
          <p className="mt-1">
            OpsIQ is for business operations, business metrics, and financial/business performance
            data. <strong>Do not upload</strong>: passwords, API keys or credentials, payment-card
            data, government IDs, health data, sensitive employee or customer personal data, or
            other regulated secrets. See{" "}
            <Link href="/privacy" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">Privacy</Link>{" "}
            for the full data policy.
          </p>
        </section>

        <section>
          <h2 className="font-semibold text-foreground">Admission can change at any time</h2>
          <p className="mt-1">
            Beta has an initial capacity limit, and who can be admitted — including whether it is
            invite-only, open, or temporarily closed to new signups — can change at any time, for
            example if capacity is reached, or if a security or tenant-isolation issue is found
            that needs to be fixed before more people are admitted. The signup page will show the
            current access guidance.
          </p>
        </section>

        <section>
          <h2 className="font-semibold text-foreground">Email verification is required</h2>
          <p className="mt-1">
            After you sign up, you&rsquo;ll receive a verification email. You must click the link
            in that email before you can sign in and use your account.
          </p>
        </section>

        <section>
          <h2 className="font-semibold text-foreground">Feedback and support</h2>
          <p className="mt-1">
            Use the &ldquo;Send beta feedback / Report a problem&rdquo; link inside the product, or
            email{" "}
            <a href={CONTACT_MAILTO} className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline [overflow-wrap:anywhere]">
              {CONTACT_EMAIL}
            </a>
            . Beta feedback directly shapes what we build next.
          </p>
        </section>
      </div>
    </main>
  );
}
