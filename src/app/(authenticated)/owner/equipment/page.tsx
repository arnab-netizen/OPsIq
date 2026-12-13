"use client";
import { useState, useEffect, useCallback } from "react";
import { Button } from "@/ui/primitives/button";
import { EmptyState } from "@/ui/primitives/states";
import { PageHeader } from "@/ui/primitives/page-header";
import { PageContainer } from "@/ui/primitives/page-container";
import { classifyOperatorError } from "@/lib/operator-error-governance";

interface EquipmentRow { id: string; name: string; equipmentType: string; status: string; downtimeState: string; maintenanceDueAt: string | null; maintenanceOverdue: boolean; utilization: number | null }

async function apiFetch(path: string, init?: RequestInit) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Request failed");
  return data;
}

/** Equipment register: shows state only. Changes go through PATCH /api/owner/equipment, which authorises, audits and feeds the capacity gate. */
export default function EquipmentPage() {
  const [rows, setRows] = useState<EquipmentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiFetch("/api/owner/equipment");
      setRows(data.equipment ?? []);
      setError(null);
    } catch (e) {
      setError(classifyOperatorError(e, { context: "load" }).operatorMessage);
    }
  }, []);

  // Pure fetch in the effect body (state is set only after the promise settles), like inventory/page.tsx.
  useEffect(() => {
    let live = true;
    apiFetch("/api/owner/equipment")
      .then((data) => { if (live) setRows(data.equipment ?? []); })
      .catch((e) => { if (live) setError(classifyOperatorError(e, { context: "load" }).operatorMessage); });
    return () => { live = false; };
  }, []);

  async function setDowntime(id: string, downtimeState: "up" | "down") {
    setBusyId(id);
    try {
      await apiFetch("/api/owner/equipment", { method: "PATCH", body: JSON.stringify({ equipmentId: id, downtimeState }) });
      await load();
    } catch (e) {
      setError(classifyOperatorError(e, { context: "load" }).operatorMessage);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <PageContainer>
      <PageHeader title="Equipment" description="Capacity-critical equipment, its downtime and maintenance. Downtime here is read by the capacity gate." />
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      {rows && rows.length === 0 ? <EmptyState title="No equipment recorded" description="Record equipment so capacity and maintenance risk can be assessed." /> : null}
      <ul className="divide-y">
        {(rows ?? []).map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-4 py-3">
            <div>
              <p className="font-medium">{r.name} <span className="text-xs text-gray-500">({r.equipmentType})</span></p>
              <p className="text-xs text-gray-600">
                {r.downtimeState === "down" ? "Down" : "Operational"}
                {r.maintenanceDueAt ? ` · maintenance due ${new Date(r.maintenanceDueAt).toLocaleDateString()}` : ""}
                {r.maintenanceOverdue ? " · OVERDUE" : ""}
              </p>
            </div>
            <Button disabled={busyId === r.id} onClick={() => void setDowntime(r.id, r.downtimeState === "down" ? "up" : "down")}>
              {r.downtimeState === "down" ? "Mark operational" : "Mark down"}
            </Button>
          </li>
        ))}
      </ul>
    </PageContainer>
  );
}
