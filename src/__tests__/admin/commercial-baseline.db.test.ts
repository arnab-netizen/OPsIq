/** [db] Provenance is append-only and default-deny: nothing counts as genuine until an operator verifies it. */
import { describe, it, expect } from "vitest";
import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { classifyAccountProvenance, getCommercialBaselineView } from "@/services/admin/commercial-baseline.service";

describe("[db] commercial baseline provenance", () => {
  it("excludes an unclassified account, counts it only after EXTERNAL_CONFIRMED, replays idempotently, and reverts when reclassified", async () => {
    const operator = randomUUID();
    const userId = randomUUID();
    const workspaceId = randomUUID();
    await db.user.create({ data: { id: operator, email: `op-${operator}@example.com`, isActive: true, updatedAt: new Date() } });
    await db.user.create({ data: { id: userId, email: `cb-${userId}@example.com`, isActive: true, updatedAt: new Date() } });
    await db.workspace.create({ data: { id: workspaceId, name: "cb", slug: `cb-${workspaceId}` } });
    await db.workspaceMembership.create({ data: { workspaceId, userId, role: "admin" } });

    const base = await getCommercialBaselineView();
    expect(base.accounts.find((a) => a.userId === userId)?.classification).toBe("UNCLASSIFIED");
    const before = base.genuineExternal.registeredUsers;

    expect((await classifyAccountProvenance({ userId, classification: "EXTERNAL_CONFIRMED", basis: "synthetic test: verified external" }, operator)).replayed).toBe(false);
    expect((await classifyAccountProvenance({ userId, classification: "EXTERNAL_CONFIRMED", basis: "synthetic test: verified external" }, operator)).replayed).toBe(true);
    const after = await getCommercialBaselineView();
    expect(after.genuineExternal.registeredUsers).toBe(before + 1);
    expect(after.genuineExternal.customerBusinesses).toBeGreaterThanOrEqual(1);

    await classifyAccountProvenance({ userId, classification: "QA", basis: "synthetic test: reclassified as QA" }, operator);
    expect((await getCommercialBaselineView()).genuineExternal.registeredUsers).toBe(before);
  });
});
