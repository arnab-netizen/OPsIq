"use client";

/**
 * Worker surface: the signed-in member's own assigned work and evidence submission.
 * Display + form only: assignment, proof contract, separation of duties and authorization are enforced by the server
 * (GET /api/employee/tasks is self-scoped; POST /api/proof/submit derives the actor and contract server-side).
 */
import { useCallback, useEffect, useState } from "react";
import { Button, Input, PageContainer, PageHeader } from "@/ui/primitives";
import { ProofType } from "@/domain/execution/proof";
import { httpErrorFromEnvelope } from "@/lib/governed-mutation-client";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";

interface AssignedAction { id: string; businessId: string; actionId: string; actionDomain: string; status: string; priority: string; dueAt: string | null }
interface WorkTask { id: string; title: string; description?: string | null; status: string; priority?: string | null; dueAt?: string | null }

async function loadTasks(): Promise<{ tasks: WorkTask[]; error: unknown }> {
  try {
    const res = await fetch("/api/employee/tasks", { credentials: "same-origin" });
    const body = await res.json().catch(() => null);
    if (!res.ok) return { tasks: [], error: httpErrorFromEnvelope(res.status, body) };
    const list = Array.isArray(body) ? body : Array.isArray(body?.tasks) ? body.tasks : Array.isArray(body?.data) ? body.data : [];
    return { tasks: list as WorkTask[], error: null };
  } catch (e) {
    return { tasks: [], error: e };
  }
}

async function loadActions(): Promise<AssignedAction[]> {
  try {
    const res = await fetch("/api/employee/assigned-actions", { credentials: "same-origin" });
    const body = await res.json().catch(() => null);
    return res.ok && Array.isArray(body?.actions) ? (body.actions as AssignedAction[]) : [];
  } catch { return []; }
}

export default function WorkPage() {
  const [actions, setActions] = useState<AssignedAction[]>([]);
  const [amount, setAmount] = useState<Record<string, string>>({});
  const [reqNotice, setReqNotice] = useState<Record<string, string>>({});
  const [tasks, setTasks] = useState<WorkTask[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<Record<string, string>>({});
  const [proofType, setProofType] = useState<Record<string, string>>({});
  const [note, setNote] = useState<Record<string, string>>({});
  const [fileHash, setFileHash] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [blockerNotice, setBlockerNotice] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    const r = await loadTasks();
    setTasks(r.tasks); setError(r.error); setLoading(false);
  }, []);
  useEffect(() => { void loadActions().then(setActions); }, []);
  useEffect(() => { void loadTasks().then((r) => { setTasks(r.tasks); setError(r.error); setLoading(false); }); }, []);

  async function requestApproval(a: AssignedAction) {
    setBusy(a.id);
    const raw = (amount[a.id] ?? "").trim();
    const amountCents = raw === "" ? undefined : Math.round(Number(raw) * 100);
    if (amountCents !== undefined && (!Number.isFinite(amountCents) || amountCents < 0)) { setReqNotice((n) => ({ ...n, [a.id]: "Enter the amount at stake as a number, or leave it blank if unknown." })); setBusy(null); return; }
    try {
      const key = crypto.randomUUID();
      const res = await fetch("/api/owner/approval", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ idempotencyKey: key, businessId: a.businessId, actionId: a.actionId, ...(amountCents !== undefined ? { amountCents } : {}) }),
      });
      const body = await res.json().catch(() => null);
      setReqNotice((n) => ({ ...n, [a.id]: res.ok ? "Approval requested. Your manager or the owner will decide." : (body?.error?.message ?? body?.error ?? "That could not be requested.") }));
    } catch { setReqNotice((n) => ({ ...n, [a.id]: "That could not be requested. Try again." })); }
    finally { setBusy(null); }
  }

  async function raiseBlocker(taskId: string, blocker: string) {
    try {
      const res = await fetch("/api/employee/escalations", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ taskId, blocker }),
      });
      const body = await res.json().catch(() => null);
      const target = body?.route?.target;
      setBlockerNotice((n) => ({ ...n, [taskId]: res.ok ? `Raised${target ? ` — routed to ${String(target).replace(/_/g, " ")}` : ""}.` : (body?.error?.message ?? body?.error ?? "That could not be raised.") }));
    } catch { setBlockerNotice((n) => ({ ...n, [taskId]: "That could not be raised. Try again." })); }
  }

  async function moveTask(taskId: string, to: string) {
    try {
      const res = await fetch(`/api/employee/tasks/${taskId}/status`, {
        method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ to }),
      });
      const body = await res.json().catch(() => null);
      setBlockerNotice((n) => ({ ...n, [taskId]: res.ok ? `Updated — now ${String(body?.status ?? to).replace(/_/g, " ").toLowerCase()}.` : (body?.error?.message ?? body?.error ?? "That update is not allowed right now.") }));
      if (res.ok) await refresh();
    } catch { setBlockerNotice((n) => ({ ...n, [taskId]: "That could not be updated. Try again." })); }
  }

  async function submit(taskId: string) {
    setBusy(taskId);
    try {
      const res = await fetch("/api/proof/submit", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ taskId, submission: { proofType: proofType[taskId] || ProofType.PHOTO, fields: { note: note[taskId] ?? "" }, fileHash: fileHash[taskId] || null } }),
      });
      const body = await res.json().catch(() => null);
      const ok = res.ok && body?.ok !== false;
      setNotice((n) => ({ ...n, [taskId]: ok ? "Evidence submitted for review." : (body?.reason ?? body?.error?.message ?? body?.error ?? "That could not be submitted.") }));
      if (ok) await refresh();
    } catch {
      setNotice((n) => ({ ...n, [taskId]: "That could not be submitted. Try again." }));
    } finally { setBusy(null); }
  }

  return (
    <PageContainer>
      <PageHeader title="My work" description="The work assigned to you, and where you submit evidence that it was done." />
      {error != null && <div role="alert" className="mb-4 text-sm" data-testid="work-error">{toOperatorSafeError(error, "load").error}</div>}
      {loading && <p className="text-sm text-muted-foreground">Loading your work…</p>}
      {!loading && !error && tasks.length === 0 && <p className="text-sm text-muted-foreground" data-testid="work-empty">Nothing is assigned to you right now.</p>}
      {actions.length > 0 && (
        <section className="mb-8" data-testid="work-actions">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">Assigned actions</h2>
          <ul className="flex flex-col gap-3">
            {actions.map((a) => (
              <li key={a.id} className="rounded border border-border p-4" data-testid="work-action" data-action-id={a.actionId}>
                <div className="flex flex-wrap items-baseline gap-3"><span className="font-medium">{a.actionId}</span><span className="text-xs uppercase tracking-wide text-muted-foreground">{a.actionDomain.replace(/_/g, " ")} · {a.status}</span></div>
                <details className="mt-2">
                  <summary className="cursor-pointer text-sm">Ask for approval</summary>
                  <div className="mt-2 flex flex-col gap-2 max-w-md">
                    <label className="text-xs">Amount at stake (leave blank if unknown; the owner decides when it is unknown)
                      <Input aria-label="Amount at stake" value={amount[a.id] ?? ""} onChange={(e) => { const v = e.target.value; setAmount((p) => ({ ...p, [a.id]: v })); }} />
                    </label>
                    <Button onClick={() => void requestApproval(a)} disabled={busy === a.id}>Request approval</Button>
                    {reqNotice[a.id] && <p role="status" className="text-sm" data-testid="work-request-notice">{reqNotice[a.id]}</p>}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ul className="flex flex-col gap-4">
        {tasks.map((t) => (
          <li key={t.id} className="rounded border border-border p-4" data-testid="work-task" data-task-id={t.id}>
            <div className="flex flex-wrap items-baseline gap-3">
              <h2 className="font-medium">{t.title}</h2>
              <span className="text-xs uppercase tracking-wide text-muted-foreground" data-testid="work-task-status">{t.status}</span>
            </div>
            {t.description && <p className="mt-1 text-sm text-muted-foreground">{t.description}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" onClick={() => void moveTask(t.id, "ACKNOWLEDGED")}>Acknowledge</Button>
              <Button type="button" onClick={() => void moveTask(t.id, "IN_PROGRESS")}>Start work</Button>
              <Button type="button" onClick={() => void moveTask(t.id, "COMPLETED_PENDING_REVIEW")}>Mark done for review</Button>
            </div>
            <details className="mt-3">
              <summary className="cursor-pointer text-sm">Submit evidence</summary>
              <div className="mt-2 flex flex-col gap-2 max-w-md">
                <label className="text-xs">Evidence type
                  <select className="mt-1 block w-full rounded border border-border bg-background p-1 text-sm" value={proofType[t.id] ?? ProofType.PHOTO} onChange={(e) => { const v = e.target.value; setProofType((p) => ({ ...p, [t.id]: v })); }}>
                    {Object.values(ProofType).map((v) => <option key={v} value={v}>{v.replace(/_/g, " ")}</option>)}
                  </select>
                </label>
                <label className="text-xs">What was done
                  <Input aria-label="What was done" value={note[t.id] ?? ""} onChange={(e) => { const v = e.target.value; setNote((p) => ({ ...p, [t.id]: v })); }} />
                </label>
                <label className="text-xs">Evidence reference (file fingerprint)
                  <Input aria-label="Evidence reference" value={fileHash[t.id] ?? ""} onChange={(e) => { const v = e.target.value; setFileHash((p) => ({ ...p, [t.id]: v })); }} />
                </label>
                <Button onClick={() => void submit(t.id)} disabled={busy === t.id}>Submit evidence</Button>
                {notice[t.id] && <p role="status" className="text-sm" data-testid="work-notice">{notice[t.id]}</p>}
              </div>
            </details>
            <details className="mt-2">
              <summary className="cursor-pointer text-sm">Something is blocking this</summary>
              <div className="mt-2 flex flex-wrap gap-2">
                {([["instruction_unclear", "Instruction unclear"], ["stock_issue", "Stock problem"], ["machine_issue", "Equipment problem"], ["owner_approval_needed", "Need owner approval"]] as const).map(([key, label]) => (
                  <Button key={key} type="button" onClick={() => void raiseBlocker(t.id, key)}>{label}</Button>
                ))}
              </div>
              {blockerNotice[t.id] && <p role="status" className="mt-1 text-sm" data-testid="work-blocker-notice">{blockerNotice[t.id]}</p>}
            </details>
          </li>
        ))}
      </ul>
    </PageContainer>
  );
}
