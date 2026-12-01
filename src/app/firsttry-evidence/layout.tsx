import { FirstTryHeader } from "@/components/firsttry-evidence/FirstTryHeader";
import { FirstTryFooter } from "@/components/firsttry-evidence/FirstTryFooter";
import "./firsttry-evidence.css";

/**
 * Product layout for FirstTry Evidence. It renders the product's own header and footer and uses no OpsIQ navigation,
 * authentication, subscription, database or onboarding component. Everything here is static.
 */
export default function FirstTryEvidenceLayout({ children }: { children: React.ReactNode }) {
  return (
    <div data-product="firsttry-evidence" className="flex min-h-screen flex-col bg-background text-foreground">
      <FirstTryHeader />
      {children}
      <FirstTryFooter />
    </div>
  );
}
