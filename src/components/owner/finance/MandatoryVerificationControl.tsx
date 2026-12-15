"use client";

/**
 * Owner control for the Finance policy "independent verification required". Presentation only: the server decides
 * (OWNER_MANAGE capability, provisioning, enforcement) via /api/owner/policies; this posts the owner's choice.
 */
import { useEffect, useState } from "react";
import { Badge, Button } from "@/ui/primitives";
import { idempotentFetch } from "@/lib/client-idempotency";
import { httpErrorFromEnvelope } from "@/lib/governed-mutation-client";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";

const POLICY_KEY = "finance_independent_verification_required";
const URL_ALL = "/api/owner/policies";

type PolicyRow = { policyKey: string; hardBlock: boolean; isActive?: boolean };

export function MandatoryVerificationControl() {
  const [enforced, setEnforced] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(URL_ALL);
        if (!res.ok) return alive && setEnforced(null);
        const data = (await res.json()) as { policies?: PolicyRow[] };
        const row = data.policies?.find((p) => p.policyKey === POLICY_KEY);
        if (alive) setEnforced(Boolean(row && row.hardBlock && row.isActive !== false));
      } catch {
        if (alive) setEnforced(null);
      }
    })();
    return () => { alive = false; };
  }, [reload]);

  async function set(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await idempotentFetch("finance-verify-policy", `${URL_ALL}/${POLICY_KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hardBlock: next, isActive: true }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(httpErrorFromEnvelope(res.status, body));
      } else {
        setReload((n) => n + 1);
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (enforced === null) return null;
  return (
    <section data-testid="mandatory-verification-control" className="rounded-lg border border-border p-4 space-y-2">
      <div className="flex items-center gap-2">
        <h2 className="font-semibold">Independent verification</h2>
        <Badge variant={enforced ? "success-accessible" : "muted-accessible"}>{enforced ? "Required" : "Not required"}</Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {enforced
          ? "Outcomes must be verified by someone other than the person who completed the action. Self-attestation is blocked, including for a sole operator."
          : "A sole operator may verify their own outcome; it is recorded as self-attested and never counted as independent evidence."}
      </p>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void set(!enforced)}>
        {enforced ? "Stop requiring independent verification" : "Require independent verification"}
      </Button>
      {error != null && <p role="alert" className="text-sm text-destructive">{toOperatorSafeError(error, "save").error}</p>}
    </section>
  );
}
