import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicSiteHeader } from "@/components/landing/PublicSiteHeader";
import { PublicSiteFooter } from "@/components/landing/PublicSiteFooter";
import { analyse } from "@/domain/financial-performance-demo";
import { FinancialPerformanceDemoClient } from "./FinancialPerformanceDemoClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Synthetic demonstration: financial performance | OpsIQ",
  robots: { index: false, follow: false },
};

/** Hidden unless the deployment explicitly enables it. Default is off, so a release without the flag shows a 404. */
export default function FinancialPerformancePreviewPage() {
  if (process.env.OPSIQ_SYNTHETIC_DEMO !== "1") notFound();
  const model = analyse();
  return (
    <main className="flex min-h-screen flex-col bg-background text-foreground">
      <PublicSiteHeader />
      <div className="mx-auto w-full max-w-5xl flex-1 px-6 py-10 break-words">
        <p role="note" className="rounded-md border border-amber-500 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
          SYNTHETIC DEMONSTRATION. All businesses, invoices and figures are invented. Nothing is connected to an accounting
          system, nothing is sent to anyone, and outcomes are simulated.
        </p>
        <h1 className="mt-6 font-display text-3xl font-bold tracking-tight">Where is the money, and what should the owner do first?</h1>
        <p className="mt-3 max-w-3xl text-base leading-relaxed text-muted-foreground">
          One view of receivables, cash estimate and client profitability, ending in decisions the owner approves, work
          that needs proof, and an outcome measured against the starting number.
        </p>
        <FinancialPerformanceDemoClient model={model} />
      </div>
      <PublicSiteFooter />
    </main>
  );
}
