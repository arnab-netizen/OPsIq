"use client";
import { useState, useEffect } from "react";
import { EmptyState } from "@/ui/primitives/states";
import { PageHeader } from "@/ui/primitives/page-header";
import { PageContainer } from "@/ui/primitives/page-container";
import { classifyOperatorError } from "@/lib/operator-error-governance";

interface Rec { id: string; staffRef: string; reasonCode: string; processAffected: string; metric: string; expectedImprovement: string; status: string; recheckDate: string | null; recheckDue: boolean }
interface Skill { id: string; staffRef: string; skill: string; proven: boolean; equipmentAuthorized: boolean }

/** Training register: read-only view. Recommendations cite observed evidence; completion (with proof) goes through the governed PATCH route. */
export default function StaffTrainingPage() {
  const [data, setData] = useState<{ recommendations: Rec[]; skills: Skill[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Pure fetch in the effect body (state is set only after the promise settles), like inventory/page.tsx.
  useEffect(() => {
    let live = true;
    fetch("/api/owner/staff-training", { headers: { "Content-Type": "application/json" } })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error ?? "Request failed");
        if (live) setData({ recommendations: body.recommendations ?? [], skills: body.skills ?? [] });
      })
      .catch((e) => { if (live) setError(classifyOperatorError(e, { context: "load" }).operatorMessage); });
    return () => { live = false; };
  }, []);

  return (
    <PageContainer>
      <PageHeader title="Staff training" description="Training recommended from observed gaps, and the skills each person has proven. Completed training is rechecked on its date." />
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      {data && data.recommendations.length === 0 && data.skills.length === 0 ? <EmptyState title="No training recorded" description="Training is recommended only from observed evidence, such as repeated errors or rejected proof." /> : null}
      <ul className="divide-y">
        {(data?.recommendations ?? []).map((r) => (
          <li key={r.id} className="py-3">
            <p className="font-medium">
              {r.staffRef} <span className="text-xs text-gray-500">{r.processAffected} · {r.status}</span>
              {r.recheckDue ? <span className="ml-2 rounded bg-orange-100 px-2 py-0.5 text-xs text-orange-800">Recheck due</span> : null}
            </p>
            <p className="text-xs text-gray-600">{r.reasonCode} · metric: {r.metric} · expected: {r.expectedImprovement}</p>
          </li>
        ))}
      </ul>
      {data && data.skills.length > 0 ? (
        <ul className="mt-6 divide-y">
          {data.skills.map((s) => (
            <li key={s.id} className="py-2 text-sm">{s.staffRef} · {s.skill} · {s.proven ? "proven" : "not proven"}{s.equipmentAuthorized ? " · equipment authorised" : ""}</li>
          ))}
        </ul>
      ) : null}
    </PageContainer>
  );
}
