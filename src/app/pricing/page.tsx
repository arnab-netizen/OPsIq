import Link from "next/link";
import { PublicLink } from "@/components/navigation/PublicLink";
import { PUBLIC_GRACE_DAYS_COPY, PUBLIC_PLAN_NAME, PUBLIC_PRICE_DISPLAY } from "@/domain/billing/public-pricing";
import { CONTACT_EMAIL, CONTACT_MAILTO } from "@/lib/contact";
import { PublicBetaCta } from "@/components/landing/PublicBetaCta";
import { PRIMARY_CTA_CLASS } from "@/components/landing/cta-styles";
import { buildPublicPageMetadata } from "@/lib/public-page-metadata";

export const metadata = buildPublicPageMetadata({
  path: "/pricing",
  title: "Pricing | OpsIQ",
  description: "OpsIQ is currently available as a free beta with no credit card required. Paid subscriptions are not yet available and no price has been announced.",
});

const LINK = "text-[var(--primary-text)] underline underline-offset-2 hover:no-underline [overflow-wrap:anywhere]";

export default function PricingPage() {
  return (
    <main className="mx-auto min-h-screen w-full max-w-2xl px-6 py-12 text-foreground">
      <PublicLink href="/" className="text-sm text-[var(--primary-text)] hover:underline">
        &larr; Back to OpsIQ
      </PublicLink>
      <h1 className="mt-6 text-3xl font-bold tracking-tight">Pricing</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        OpsIQ is a governed business decision-support service for owner-run businesses. There is one plan.
      </p>
      <p className="mt-3 text-sm font-medium text-foreground" data-testid="pricing-current-status">
        OpsIQ is currently available as a free beta. No credit card is required. Paid subscriptions are not yet available.
      </p>
      <div className="mt-4" data-testid="pricing-cta">
        <PublicBetaCta triggerClassName={`${PRIMARY_CTA_CLASS} w-full sm:w-auto`} />
      </div>

      <div className="mt-8 space-y-5 text-sm leading-relaxed text-muted-foreground">
        <section>
          <h2 className="font-semibold text-foreground">Free beta: your first diagnosis</h2>
          <p className="mt-1">
            With beta access, set up your business and receive your first diagnosis and first recommended move
            without paying and without entering a payment method.
          </p>
        </section>

        <section>
          <h2 className="font-semibold text-foreground">{PUBLIC_PLAN_NAME}: planned, not yet launched</h2>
          <p className="mt-1">
            {PUBLIC_PLAN_NAME} is the planned paid offering. It has not launched. It is intended to keep the work going after
            your first diagnosis: resolving approvals and continuing governed execution of the recommended actions for your business.
          </p>
          <p className="mt-2" data-testid="pricing-preview-note">
            Broader governed execution is currently subject to the Preview limitations: those screens exist in the beta, may be
            incomplete, and have not yet been shown working in routine production use. See the{" "}
            <PublicLink href="/#platform" className={LINK}>capability map</PublicLink> for what is available today, in preview and in
            development.
          </p>
          <p className="mt-2">
            <strong className="text-foreground">Price:</strong>{" "}
            {PUBLIC_PRICE_DISPLAY ?? "to be announced. Paid plans have not opened yet, and the exact price is shown here and in checkout before you pay."}
          </p>
        </section>

        <section>
          <h2 className="font-semibold text-foreground">How billing will work once paid subscriptions are available</h2>
          <p className="mt-1" data-testid="pricing-billing-future">
            None of this applies today: no checkout is open and no payment can be made. These are the billing terms that will apply
            once paid subscriptions become available.
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>The subscription is monthly and renews automatically until you cancel.</li>
            <li>
              Payment is handled by Paddle, our reseller and Merchant of Record. Paddle charges you, collects
              applicable sales tax or VAT at checkout, and issues your receipt. OpsIQ never sees your card details.
            </li>
            <li>
              Once subscriptions are available, you can cancel any time from the Billing page inside your OpsIQ account. Access continues until the end of the period you
              have paid for.
            </li>
            <li>
              If a renewal payment fails, Paddle retries it. Your access continues for up to {PUBLIC_GRACE_DAYS_COPY} days after the missed
              renewal date while you update your payment method from the Billing page.
            </li>
          </ul>
        </section>

        <p>
          See the{" "}
          <Link href="/refund-policy" className={LINK}>Refund and cancellation policy</Link>,{" "}
          <Link href="/terms" className={LINK}>Terms</Link>, and{" "}
          <Link href="/privacy" className={LINK}>Privacy</Link>. Questions:{" "}
          <a href={CONTACT_MAILTO} className={LINK}>{CONTACT_EMAIL}</a>.
        </p>
      </div>
    </main>
  );
}
