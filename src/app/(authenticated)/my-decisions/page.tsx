"use client";

/**
 * Supervisor surface: approval requests this member may decide (owner-granted authority, within its domain, business and amount).
 * Display + buttons only: who may decide, the authority bounds, expiry and separation of duties are enforced by the server
 * (GET/PATCH /api/owner/approval -> resolveApproverEligibility).
 */
import { useCallback, useEffect, useState } from "react";
import { Button, Input, PageContainer, PageHeader } from "@/ui/primitives";
import { httpErrorFromEnvelope } from "@/lib/governed-mutation-client";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";

interface Approval { id: string; status: string; actionId: string | null; actionDomain: string | null; amountCents?: number | string | null; requestedBy: string }

async function loadApprovals(): Promise<{ approvals: Approval[]; error: unknown }> {
  try {
    const res = await fetch("/api/owner/approval?status=PENDING", { credentials: "same-origin" });
    const body = await res.json().catch(() => null);
    if (!res.ok) return { approvals: [], error: httpErrorFromEnvelope(res.status, body) };
    return { approvals: Array.isArray(body?.approvals) ? body.approvals : [], error: null };
  } catch (e) { return { approvals: [], error: e }; }
}

export default function DecisionsPage() {
  const [items, setItems] = useState<Approval[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [rationale, setRationale] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = useCallback(async () => { const r = await loadApprovals(); setItems(r.approvals); setError(r.error); setLoading(false); }, []);
  useEffect(() => { void loadApprovals().then((r) => { setItems(r.approvals); setError(r.error); setLoading(false); }); }, []);

  async function decide(id: string, decision: "APPROVED" | "REJECTED" | "DEFERRED") {
    setBusy(id);
    try {
      const res = await fetch("/api/owner/approval", {
        method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "decide", approvalId: id, decision, rationale: rationale[id] || undefined }),
      });
      const body = await res.json().catch(() => null);
      setNotice((n) => ({ ...n, [id]: res.ok ? "Decision recorded." : (body?.error?.message ?? body?.error ?? "That decision could not be recorded.") }));
      if (res.ok) await refresh();
    } catch { setNotice((n) => ({ ...n, [id]: "That decision could not be recorded. Try again." })); }
    finally { setBusy(null); }
  }

  return (
    <PageContainer>
      <PageHeader title="Decisions" description="Approval requests you are entitled to decide. Anything outside your granted authority stays with the owner." />
      {error != null && <div role="alert" className="mb-4 text-sm" data-testid="decisions-error">{toOperatorSafeError(error, "load").error}</div>}
      {loading && <p className="text-sm text-muted-foreground">Loading requests…</p>}
      {!loading && !error && items.length === 0 && <p className="text-sm text-muted-foreground" data-testid="decisions-empty">No pending requests for you.</p>}
      <ul className="flex flex-col gap-4">
        {items.map((a) => (
          <li key={a.id} className="rounded border border-border p-4" data-testid="decision-item" data-approval-id={a.id}>
            <div className="flex flex-wrap items-baseline gap-3">
              <span className="font-medium">{a.actionId ?? "Request"}</span>
              <span className="text-xs uppercase tracking-wide text-muted-foreground">{(a.actionDomain ?? "owner decision").replace(/_/g, " ")}{a.amountCents != null ? ` · ${(Number(a.amountCents) / 100).toFixed(2)}` : " · amount not declared"}</span>
            </div>
            <div className="mt-3 flex flex-col gap-2 max-w-md">
              <label className="text-xs">Rationale (optional)
                <Input aria-label="Rationale" value={rationale[a.id] ?? ""} onChange={(e) => { const v = e.target.value; setRationale((r) => ({ ...r, [a.id]: v })); }} />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void decide(a.id, "APPROVED")} disabled={busy === a.id}>Approve</Button>
                <Button onClick={() => void decide(a.id, "REJECTED")} disabled={busy === a.id}>Reject</Button>
                <Button onClick={() => void decide(a.id, "DEFERRED")} disabled={busy === a.id}>Defer</Button>
              </div>
              {notice[a.id] && <p role="status" className="text-sm" data-testid="decision-notice">{notice[a.id]}</p>}
            </div>
          </li>
        ))}
      </ul>
    </PageContainer>
  );
}
