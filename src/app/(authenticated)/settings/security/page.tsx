import { TwoStepSettings } from "@/components/account/TwoStepSettings";
import { PasskeySettings } from "@/components/account/PasskeySettings";

export const metadata = { title: "Sign-in security | OpsIQ" };

export default function SecurityPage() {
  return (
    <>
      <TwoStepSettings />
      <PasskeySettings />
    </>
  );
}
