"use client";

/**
 * Independent verifier surface: evidence awaiting review (never the verifier's own submissions).
 * Display + form only: eligibility (owner-granted proof-review permission), separation of duties and the proof state machine
 * are enforced by the server (GET/POST /api/proof/review).
 */
import { useCallback, useEffect, useState } from "react";
import { Button, Input, PageContainer, PageHeader } from "@/ui/primitives";
import { httpErrorFromEnvelope } from "@/lib/governed-mutation-client";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";

interface QueueProof { id: string; taskId: string | null; taskTitle: string | null; status: string; proofType: string; submittedAt: string | null }

async function loadQueue(): Promise<{ proofs: QueueProof[]; error: unknown }> {
  try {
    const res = await fetch("/api/proof/review", { credentials: "same-origin" });
    const body = await res.json().catch(() => null);
    if (!res.ok) return { proofs: [], error: httpErrorFromEnvelope(res.status, body) };
    const list = Array.isArray(body?.proofs) ? body.proofs : Array.isArray(body?.data?.proofs) ? body.data.proofs : [];
    return { proofs: list as QueueProof[], error: null };
  } catch (e) {
    return { proofs: [], error: e };
  }
}

export default function VerifyPage() {
  const [proofs, setProofs] = useState<QueueProof[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => { const r = await loadQueue(); setProofs(r.proofs); setError(r.error); setLoading(false); }, []);
  useEffect(() => { void loadQueue().then((r) => { setProofs(r.proofs); setError(r.error); setLoading(false); }); }, []);

  async function review(proofId: string, to: "ACCEPTED" | "REJECTED" | "RESUBMISSION_REQUIRED") {
    setBusy(proofId);
    try {
      const res = await fetch("/api/proof/review", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ proofId, to, reason: reason[proofId] || undefined }),
      });
      const body = await res.json().catch(() => null);
      setNotice((n) => ({ ...n, [proofId]: res.ok ? "Recorded." : (body?.error?.message ?? body?.error ?? "That could not be recorded.") }));
      if (res.ok) await refresh();
    } catch {
      setNotice((n) => ({ ...n, [proofId]: "That could not be recorded. Try again." }));
    } finally { setBusy(null); }
  }

  return (
    <PageContainer>
      <PageHeader title="Verify evidence" description="Evidence submitted by others that needs an independent check. You cannot review your own." />
      {error != null && <div role="alert" className="mb-4 text-sm" data-testid="verify-error">{toOperatorSafeError(error, "load").error}</div>}
      {loading && <p className="text-sm text-muted-foreground">Loading the queue…</p>}
      {!loading && !error && proofs.length === 0 && <p className="text-sm text-muted-foreground" data-testid="verify-empty">Nothing is waiting for review.</p>}
      <ul className="flex flex-col gap-4">
        {proofs.map((p) => (
          <li key={p.id} className="rounded border border-border p-4" data-testid="verify-item" data-proof-id={p.id}>
            <div className="flex flex-wrap items-baseline gap-3">
              <h2 className="font-medium">{p.taskTitle ?? "Task"}</h2>
              <span className="text-xs uppercase tracking-wide text-muted-foreground">{p.proofType.replace(/_/g, " ")} · {p.status.replace(/_/g, " ")}</span>
            </div>
            <div className="mt-3 flex flex-col gap-2 max-w-md">
              <label className="text-xs">Reason (required to reject or ask for more)
                <Input aria-label="Reason" value={reason[p.id] ?? ""} onChange={(e) => { const v = e.target.value; setReason((r) => ({ ...r, [p.id]: v })); }} />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void review(p.id, "ACCEPTED")} disabled={busy === p.id}>Accept</Button>
                <Button onClick={() => void review(p.id, "REJECTED")} disabled={busy === p.id}>Reject</Button>
                <Button onClick={() => void review(p.id, "RESUBMISSION_REQUIRED")} disabled={busy === p.id}>Ask for more</Button>
              </div>
              {notice[p.id] && <p role="status" className="text-sm" data-testid="verify-notice">{notice[p.id]}</p>}
            </div>
          </li>
        ))}
      </ul>
    </PageContainer>
  );
}
