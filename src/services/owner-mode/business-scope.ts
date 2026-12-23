/**
 * Business-scope guard for owner-mode write paths.
 *
 * One owner workspace may hold many businesses. When a business-specific owner-mode row is written
 * (capacity / workload / proof / standing instruction), its `businessId` MUST be validated to belong to
 * the workspace before it is persisted. This guard rejects a cross-workspace `businessId` (so a caller
 * can never attach a row to a business outside its own workspace) and never trusts a raw client-supplied
 * id without this server-side check.
 *
 * Reused by every business-aware owner-mode writer so the validation rule lives in exactly one place.
 */
import { NotFoundError } from "@/infra/errors";

/** Minimal `OwnerBusiness` lookup surface (DI-friendly; matches the generated Prisma delegate). */
export interface BusinessScopeDb {
  ownerBusiness: {
    findFirst(args: { where: { id: string; workspaceId: string }; select?: { id: true } }): Promise<{ id: string } | null>;
  };
}

/** Thrown when a supplied `businessId` does not belong to the workspace it is being written under. */
export class BusinessScopeError extends Error {
  readonly code = "BUSINESS_SCOPE_VIOLATION";
  constructor(workspaceId: string, businessId: string) {
    super(`Business ${businessId} does not belong to workspace ${workspaceId}; refusing cross-workspace write.`);
    this.name = "BusinessScopeError";
  }
}

/**
 * Assert that `businessId` is a real business inside `workspaceId`. Throws `BusinessScopeError` otherwise.
 * Server-side authority: the business must exist AND be scoped to the workspace — a row from another
 * workspace returns null here and is rejected.
 */
export async function assertBusinessInWorkspace(db: BusinessScopeDb, workspaceId: string, businessId: string): Promise<void> {
  const found = await db.ownerBusiness.findFirst({ where: { id: businessId, workspaceId }, select: { id: true } });
  if (!found) throw new BusinessScopeError(workspaceId, businessId);
}

/** Delegates needed by {@link assertOwnerReferencesInWorkspace} (matches the generated Prisma client). */
export interface OwnerReferenceDb extends BusinessScopeDb {
  vendorRecord: { findFirst(args: { where: { id: string; workspaceId: string }; select?: { id: true } }): Promise<{ id: string } | null> };
  stockItem: { findMany(args: { where: { id: { in: string[] }; workspaceId: string }; select?: { id: true } }): Promise<Array<{ id: string }>> };
}

/**
 * A-08: every client-supplied reference on an owner write path (business, vendor, stock items) must belong to the
 * caller's workspace BEFORE anything is persisted. The refusal is a NotFoundError (404) for a foreign, a
 * nonexistent and a malformed-ownership reference alike, so it is not an existence oracle for other tenants' ids.
 */
export async function assertOwnerReferencesInWorkspace(
  db: OwnerReferenceDb,
  workspaceId: string,
  refs: { businessId?: string | null; vendorId?: string | null; stockItemIds?: ReadonlyArray<string> }
): Promise<void> {
  if (refs.businessId) {
    const b = await db.ownerBusiness.findFirst({ where: { id: refs.businessId, workspaceId }, select: { id: true } });
    if (!b) throw new NotFoundError("OwnerBusiness", refs.businessId);
  }
  if (refs.vendorId) {
    const v = await db.vendorRecord.findFirst({ where: { id: refs.vendorId, workspaceId }, select: { id: true } });
    if (!v) throw new NotFoundError("VendorRecord", refs.vendorId);
  }
  const ids = [...new Set(refs.stockItemIds ?? [])];
  if (ids.length > 0) {
    const found = await db.stockItem.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true } });
    const have = new Set(found.map((s) => s.id));
    const missing = ids.find((id) => !have.has(id));
    if (missing) throw new NotFoundError("StockItem", missing);
  }
}
