"use client";

import { useCallback, useEffect, useState } from "react";
import { httpResponseErrorFromBody, toOperatorSafeError } from "@/lib/operator-safe-errors";
import { Badge, Button, Input, CardDashboardSkeleton, PageHeader, PageContainer } from "@/ui/primitives";

/**
 * Delegated staff UI — the finance and budget actions delegated to the signed-in person, with only what is needed to execute them.
 * Every decision is the server's: this page lists (GET /api/owner/my-delegated-actions) and submits start / block / complete to the
 * execution routes, which enforce assignee-only authority, current membership, delegated spending limits and approvals. It never shows
 * exposure or any financial figure, and it cannot reassign, cancel, approve or verify (owner-level capabilities).
 */

interface DelegatedAction { kind: "finance" | "budget"; id: string; title: string; description: string | null; status: string; dueAt: string | null; requiredProof: string | null; verificationMethod: string }

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpResponseErrorFromBody(res.status, { error: data?.error?.message ?? data?.error });
  return data;
}

export default function MyDelegatedActionsPage() {
  const [actions, setActions] = useState<DelegatedAction[] | null>(null);
  // Always an operator-safe message (see toOperatorSafeError); a raw error is never rendered.
  const [safeError, setSafeError] = useState<{ error: string; recovery: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [completing, setCompleting] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [evidence, setEvidence] = useState("");
  const [impact, setImpact] = useState("");

  const load = useCallback(async () => {
    try { setActions(((await api("/api/owner/my-delegated-actions")) as { actions: DelegatedAction[] }).actions); setSafeError(null); }
    catch (e) { setSafeError(toOperatorSafeError(e, "load")); setActions([]); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount is intentional
  useEffect(() => { void load(); }, [load]);

  async function progress(a: DelegatedAction, status: "in_progress" | "blocked" | "completed") {
    const body: Record<string, unknown> = { status };
    if (status === "completed") {
      const refs = evidence.split(",").map((x) => x.trim()).filter(Boolean);
      if (!notes.trim() || refs.length === 0) { setSafeError({ error: "Completion notes and at least one evidence reference are required.", recovery: "Add them and submit again." }); return; }
      body.completionNotes = notes.trim();
      body.completionEvidence = refs;
      if (a.kind === "budget" && impact.trim() !== "" && Number.isFinite(Number(impact))) body.actualImpact = Number(impact);
    }
    setBusy(true); setSafeError(null);
    try { await api(a.kind === "finance" ? `/api/owner/finance/actions/${a.id}/execute` : `/api/owner/budget/actions/${a.id}/execute`, { method: "PATCH", body: JSON.stringify(body) }); setCompleting(null); setNotes(""); setEvidence(""); setImpact(""); await load(); }
    catch (e) { setSafeError(toOperatorSafeError(e, "action")); }
    finally { setBusy(false); }
  }

  return (
    <PageContainer>
      <PageHeader title="My delegated actions" />
      {safeError && <p role="alert" className="text-sm text-destructive mb-2">{safeError.error} {safeError.recovery}</p>}
      {actions === null ? <CardDashboardSkeleton /> : actions.length === 0 ? <p className="text-sm text-muted-foreground">Nothing is delegated to you right now.</p> : (
        <div className="space-y-2">
          {actions.map((a) => (
            <div key={`${a.kind}-${a.id}`} className="border rounded p-3">
              <div className="flex justify-between items-start gap-2"><span className="font-semibold">{a.title}</span><Badge variant="default-accessible">{a.status.replace("_", " ")}</Badge></div>
              {a.description && <p className="text-sm text-muted-foreground mt-1">{a.description}</p>}
              {a.dueAt && <div className="text-xs text-muted-foreground">Due {new Date(a.dueAt).toLocaleDateString()}</div>}
              {a.requiredProof && <div className="text-xs text-muted-foreground">Proof needed: {a.requiredProof}</div>}
              <div className="text-xs text-muted-foreground">How it will be verified: {a.verificationMethod}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                {a.status === "assigned" && <Button onClick={() => progress(a, "in_progress")} disabled={busy}>Start</Button>}
                {(a.status === "in_progress") && <Button onClick={() => progress(a, "blocked")} disabled={busy}>Report blocked</Button>}
                {(a.status === "in_progress" || a.status === "blocked") && completing !== a.id && <Button onClick={() => setCompleting(a.id)} disabled={busy}>Complete with evidence</Button>}
              </div>
              {completing === a.id && (
                <div className="mt-2 space-y-2">
                  <Input aria-label="Completion notes" placeholder="What was done" value={notes} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNotes(e.target.value)} />
                  <Input aria-label="Evidence references" placeholder="Evidence references, comma-separated" value={evidence} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEvidence(e.target.value)} />
                  {a.kind === "budget" && <Input aria-label="Actual impact (optional)" placeholder="Actual impact, if known — verified independently before it counts" inputMode="decimal" value={impact} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setImpact(e.target.value)} />}
                  <div className="flex gap-2"><Button onClick={() => progress(a, "completed")} disabled={busy}>Submit completion</Button><Button onClick={() => setCompleting(null)} disabled={busy}>Cancel</Button></div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </PageContainer>
  );
}
