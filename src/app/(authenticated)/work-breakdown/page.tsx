"use client";

/**
 * Supervisor surface: split approved process work into packages and assign them.
 * Display + form only: who may assign (owner-granted permission), amount/type/location/reporting-scope limits, dependency
 * validity, evidence contract and plan activation are enforced by the server (/api/supervisor/work-breakdown).
 */
import { useEffect, useState } from "react";
import { Button, Input, PageContainer, PageHeader } from "@/ui/primitives";

interface OpenTask { taskKey: string; ownerVisibleSummary: string; status: string; severity: string; requiredEvidence: string[]; costEstimate: string | null }
interface Member { userId: string; role: string; name: string }
interface Pkg { key: string; title: string; assignedUserId: string; amount: string; dependsOn: string; evidenceFor: string }
const blank = (key: string): Pkg => ({ key, title: "", assignedUserId: "", amount: "", dependsOn: "", evidenceFor: "" });

export default function WorkBreakdownPage() {
  const [tasks, setTasks] = useState<OpenTask[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [taskKey, setTaskKey] = useState("");
  const [pkgs, setPkgs] = useState<Pkg[]>([blank("a"), blank("b")]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/supervisor/work-breakdown", { credentials: "same-origin" });
        const body = await res.json().catch(() => null);
        if (!res.ok) setError((body && (body.error?.message ?? body.error)) || "Open work could not be loaded.");
        else { setTasks(body.tasks ?? []); setMembers(body.members ?? []); }
      } catch { setError("Open work could not be loaded. Check your connection and try again."); }
      setLoading(false);
    })();
  }, []);

  function patch(i: number, field: keyof Pkg, v: string) { setPkgs((p) => p.map((x, n) => (n === i ? { ...x, [field]: v } : x))); }
  const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
  const keyOf = (s: string) => s.trim().toLowerCase();

  async function submit() {
    setBusy(true); setNotice(null);
    try {
      const packages = pkgs.map((p) => ({
        key: keyOf(p.key), title: p.title.trim() || undefined, assignedUserId: p.assignedUserId,
        amountCents: p.amount.trim() === "" ? undefined : Math.round(Number(p.amount) * 100),
        dependsOn: list(p.dependsOn).map(keyOf), evidenceFor: list(p.evidenceFor),
      }));
      const res = await fetch("/api/supervisor/work-breakdown", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ taskKey, packages }) });
      const body = await res.json().catch(() => null);
      setNotice(res.ok ? `Plan created — ${body?.packages?.length ?? packages.length} packages assigned.` : (body?.error?.message ?? body?.error ?? "That plan could not be created."));
    } catch { setNotice("That plan could not be created. Try again."); }
    finally { setBusy(false); }
  }

  return (
    <PageContainer>
      <PageHeader title="Break down work" description="Split approved work into packages, assign each to a person and say what evidence each needs." />
      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && <p role="alert" className="text-sm">{error}</p>}
      {!loading && !error && tasks.length === 0 && <p className="text-sm text-muted-foreground" data-testid="breakdown-empty">No approved work is waiting to be assigned.</p>}
      {!loading && !error && tasks.length > 0 && (
        <div className="flex flex-col gap-4 max-w-2xl">
          <label className="text-sm">Work to break down
            <select className="mt-1 block w-full rounded border border-border p-2" value={taskKey} onChange={(e) => { const v = e.target.value; setTaskKey(v); }}>
              <option value="">Choose…</option>
              {tasks.map((t) => <option key={t.taskKey} value={t.taskKey}>{t.ownerVisibleSummary}</option>)}
            </select>
          </label>
          {pkgs.map((p, i) => (
            <fieldset key={i} className="rounded border border-border p-3 flex flex-col gap-2" data-testid="breakdown-package">
              <legend className="text-xs uppercase tracking-wide text-muted-foreground">Package {p.key || i + 1}</legend>
              <label className="text-xs">Package name<Input aria-label="Package name" value={p.key} onChange={(e) => { const v = e.target.value; patch(i, "key", v); }} /></label>
              <label className="text-xs">What this package covers<Input aria-label="What this package covers" value={p.title} onChange={(e) => { const v = e.target.value; patch(i, "title", v); }} /></label>
              <label className="text-xs">Assign to
                <select aria-label="Assign to" className="mt-1 block w-full rounded border border-border p-2" value={p.assignedUserId} onChange={(e) => { const v = e.target.value; patch(i, "assignedUserId", v); }}>
                  <option value="">Choose…</option>
                  {members.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.role})</option>)}
                </select>
              </label>
              <label className="text-xs">Amount at stake (optional)<Input aria-label="Amount at stake" inputMode="decimal" value={p.amount} onChange={(e) => { const v = e.target.value; patch(i, "amount", v); }} /></label>
              <label className="text-xs">Starts after packages (comma separated)<Input aria-label="Starts after" value={p.dependsOn} onChange={(e) => { const v = e.target.value; patch(i, "dependsOn", v); }} /></label>
              <label className="text-xs">Evidence this package covers (comma separated)<Input aria-label="Evidence covered" value={p.evidenceFor} onChange={(e) => { const v = e.target.value; patch(i, "evidenceFor", v); }} /></label>
            </fieldset>
          ))}
          <div className="flex gap-2">
            <Button type="button" onClick={() => setPkgs((p) => [...p, blank(String.fromCharCode(97 + p.length))])}>Add a package</Button>
            <Button type="button" disabled={busy || !taskKey} onClick={() => void submit()}>Create plan</Button>
          </div>
          {notice && <p role="status" className="text-sm" data-testid="breakdown-notice">{notice}</p>}
        </div>
      )}
    </PageContainer>
  );
}
