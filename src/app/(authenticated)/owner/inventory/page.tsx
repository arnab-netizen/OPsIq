/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";
import { useState } from "react";
import { Button } from "@/ui/primitives/button";
import { EmptyState, LoadingState } from "@/ui/primitives/states";
import { Modal } from "@/ui/primitives/modal";
import { Input } from "@/ui/primitives/input";
import { PageHeader } from "@/ui/primitives/page-header";
import { PageContainer } from "@/ui/primitives/page-container";
import { classifyOperatorError } from "@/lib/operator-error-governance";
import { BusinessContextSelector } from "@/components/owner/BusinessContextSelector";
import { useActiveBusiness } from "@/context/active-business-context";
import { useBusinessScopedData } from "@/lib/business-scope/use-business-scoped-data";
import { useBusinessBinding } from "@/lib/business-scope/use-business-binding";

async function apiFetch(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Request failed");
  return data;
}

// Pure fetch + normalize -- no state setters here, so it is safe to call from either an effect
// body or an event handler without the effect ever synchronously triggering a state update.
async function fetchInventoryData(businessId: string, signal?: AbortSignal): Promise<{ items: any[]; suggestions: Record<string, any> }> {
  const data = await apiFetch(`/api/owner/inventory/stock-items?businessId=${businessId}`, { signal });
  const items: any[] = data.items ?? [];
  const suggestions: Record<string, any> = {};
  if (data.suggestions) {
    for (const s of data.suggestions) suggestions[s.id] = s;
  }
  return { items, suggestions };
}

const RISK_COLOR: Record<string, string> = {
  NONE: "bg-green-100 text-green-800",
  LOW: "bg-yellow-100 text-yellow-800",
  MEDIUM: "bg-orange-100 text-orange-800",
  HIGH: "bg-red-100 text-red-800",
  STOCKOUT: "bg-red-700 text-white",
};

export default function InventoryPage() {
  // The shared context is the single source of truth for the business list — see
  // customers/page.tsx for why a second, independently-fetched copy was removed (it raced the
  // context's own fetch on every mount).
  const { businesses, activeBusinessId, setActiveBusinessId, loading: contextLoading } = useActiveBusiness();
  const businessId = activeBusinessId;
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editItem, setEditItem] = useState<any | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  // An open form stays bound to the business it was opened for, so changing the business selector can never
  // silently retarget the save (A-06 mutation safety).
  const binding = useBusinessBinding();

  // Business-scoped read: data is returned only for exactly the selected business (checked at render time).
  const inventory = useBusinessScopedData(
    { businessId },
    (signal) => fetchInventoryData(businessId as string, signal),
    { enabled: !contextLoading },
  );
  const items = inventory.data?.items ?? [];
  const suggestions = inventory.data?.suggestions ?? {};
  const loadError = inventory.status === "error" ? classifyOperatorError(inventory.error, { context: "load" }).operatorMessage : null;
  const boundBusiness = businesses.find((b) => b.id === binding.boundBusinessId) ?? null;
  const awayFromBound = !!binding.boundBusinessId && !binding.isCurrent(businessId);

  const openCreate = () => {
    if (!businessId) { setError("Select a business before you add this. Your list is still loading or no business is selected."); return; }
    binding.bind(businessId);
    setForm({ sku: "", name: "", unit: "unit", currentQty: "0", reorderPoint: "0", safetyStock: "0", leadTimeDays: "0", dailyUsage: "0" });
    setShowCreate(true);
  };

  const openEdit = (item: any) => {
    if (!businessId) { setError("Select a business before you add this. Your list is still loading or no business is selected."); return; }
    binding.bind(businessId);
    setEditItem(item);
    setForm({
      sku: item.sku,
      name: item.name,
      unit: item.unit,
      currentQty: String(item.currentQty),
      reorderPoint: String(item.reorderPoint),
      safetyStock: String(item.safetyStock),
      leadTimeDays: String(item.leadTimeDays),
      dailyUsage: String(item.dailyUsage),
    });
  };

  const handleSave = async () => {
    const targetBusinessId = binding.boundBusinessId;
    if (!targetBusinessId) { setError("Select a business before you add this. Your list is still loading or no business is selected."); return; }
    setSaving(true);
    try {
      const payload = {
        businessId: targetBusinessId,
        sku: form.sku,
        name: form.name,
        unit: form.unit || "unit",
        currentQty: parseFloat(form.currentQty) || 0,
        reorderPoint: parseFloat(form.reorderPoint) || 0,
        safetyStock: parseFloat(form.safetyStock) || 0,
        leadTimeDays: parseInt(form.leadTimeDays, 10) || 0,
        dailyUsage: parseFloat(form.dailyUsage) || 0,
      };
      if (editItem) {
        await apiFetch(`/api/owner/inventory/stock-items/${editItem.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        setEditItem(null);
      } else {
        await apiFetch("/api/owner/inventory/stock-items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        setShowCreate(false);
      }
      binding.clear();
      if (targetBusinessId === businessId) inventory.reload();
    } catch (e: any) {
      setError(classifyOperatorError(e, { context: "save" }).operatorMessage);
    } finally {
      setSaving(false);
    }
  };

  const closeForm = () => { setShowCreate(false); setEditItem(null); binding.clear(); };
  const isModalOpen = showCreate || !!editItem;
  const modalTitle = editItem ? "Edit Stock Item" : "Add Stock Item";

  return (
    <PageContainer data-testid="inventory-page">
      <div className="mb-6">
        <PageHeader
          title="Inventory"
          actions={
            <div className="flex gap-3 items-center">
              <BusinessContextSelector
                businesses={businesses}
                selectedId={businessId}
                onChange={(id) => setActiveBusinessId(id)}
              />
              <Button onClick={openCreate}>+ Add Item</Button>
            </div>
          }
        />
      </div>

      {error && (
        <div className="mb-4 p-3 bg-destructive/10 text-destructive rounded text-sm">{error}</div>
      )}

      {loadError && (
        <div role="alert" className="mb-4 p-3 bg-destructive/10 text-destructive rounded text-sm flex items-center justify-between gap-3">
          <span>{loadError}</span>
          <Button variant="outline" onClick={inventory.reload}>Try again</Button>
        </div>
      )}

      {inventory.status === "loading" || (inventory.status === "idle" && contextLoading) ? (
        <LoadingState message="Loading stock items…" />
      ) : inventory.status === "error" ? null : items.length === 0 ? (
        <EmptyState
          title="No stock items yet"
          description="Add your first stock item to start tracking on-hand quantity and reorder points."
          primaryAction={{ label: "+ Add Item", onClick: openCreate }}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="inventory-table">
            <thead>
              <tr className="bg-muted text-muted-foreground">
                <th className="text-left px-4 py-2">SKU</th>
                <th className="text-left px-4 py-2">Name</th>
                <th className="text-right px-4 py-2">Current Qty</th>
                <th className="text-right px-4 py-2">Reorder Point</th>
                <th className="text-right px-4 py-2">Lead Time</th>
                <th className="text-left px-4 py-2">Risk</th>
                <th className="text-left px-4 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((item) => {
                const sug = suggestions[item.id];
                const risk = sug?.risk ?? "NONE";
                return (
                  <tr key={item.id} className="hover:bg-muted/50">
                    <td className="px-4 py-2 font-mono text-xs">{item.sku}</td>
                    <td className="px-4 py-2">{item.name}</td>
                    <td className="px-4 py-2 text-right">{Number(item.currentQty).toFixed(2)} {item.unit}</td>
                    <td className="px-4 py-2 text-right">{Number(item.reorderPoint).toFixed(2)}</td>
                    <td className="px-4 py-2 text-right">{item.leadTimeDays}d</td>
                    <td className="px-4 py-2">
                      <span className={`px-2 py-0.5 rounded text-xs font-medium ${RISK_COLOR[risk] ?? ""}`}>
                        {risk}
                      </span>
                    </td>
                    <td className="px-4 py-2">
                      <button
                        className="text-[var(--primary-text)] text-xs hover:underline"
                        onClick={() => openEdit(item)}
                      >
                        Edit
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal isOpen={isModalOpen} onClose={closeForm} title={modalTitle}>
        <div className="space-y-3">
          {awayFromBound && (
            <p role="status" className="text-sm rounded bg-muted p-2">
              This item is for <strong>{boundBusiness?.name ?? "the business you started it in"}</strong>, not the business now selected. It will be saved there.
            </p>
          )}
          <Input aria-label="SKU" placeholder="SKU" value={form.sku ?? ""} onChange={(e) => { const typedValue = e.target.value; setForm((f) => ({ ...f, sku: typedValue })); }} />
          <Input aria-label="Name" placeholder="Name" value={form.name ?? ""} onChange={(e) => { const typedValue = e.target.value; setForm((f) => ({ ...f, name: typedValue })); }} />
          <Input aria-label="Unit" placeholder="Unit (e.g. pcs)" value={form.unit ?? ""} onChange={(e) => { const typedValue = e.target.value; setForm((f) => ({ ...f, unit: typedValue })); }} />
          <Input aria-label="Current Qty" type="number" placeholder="Current Qty" value={form.currentQty ?? ""} onChange={(e) => { const typedValue = e.target.value; setForm((f) => ({ ...f, currentQty: typedValue })); }} />
          <Input aria-label="Reorder Point" type="number" placeholder="Reorder Point" value={form.reorderPoint ?? ""} onChange={(e) => { const typedValue = e.target.value; setForm((f) => ({ ...f, reorderPoint: typedValue })); }} />
          <Input aria-label="Safety Stock" type="number" placeholder="Safety Stock" value={form.safetyStock ?? ""} onChange={(e) => { const typedValue = e.target.value; setForm((f) => ({ ...f, safetyStock: typedValue })); }} />
          <Input aria-label="Lead Time (days)" type="number" placeholder="Lead Time (days)" value={form.leadTimeDays ?? ""} onChange={(e) => { const typedValue = e.target.value; setForm((f) => ({ ...f, leadTimeDays: typedValue })); }} />
          <Input aria-label="Daily Usage" type="number" placeholder="Daily Usage" value={form.dailyUsage ?? ""} onChange={(e) => { const typedValue = e.target.value; setForm((f) => ({ ...f, dailyUsage: typedValue })); }} />
        </div>
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="outline" onClick={closeForm}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>
            {editItem ? "Save changes" : "Add item"}
          </Button>
        </div>
      </Modal>
    </PageContainer>
  );
}
