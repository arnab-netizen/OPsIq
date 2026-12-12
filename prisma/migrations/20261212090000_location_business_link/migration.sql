-- A location may belong to one OwnerBusiness of the same workspace (enforced in the service). Additive nullable column; Restrict so a business with sites cannot be silently deleted.
ALTER TABLE "workspace_locations" ADD COLUMN "business_id" UUID;
ALTER TABLE "workspace_locations" ADD CONSTRAINT "workspace_locations_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "owner_businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "workspace_locations_business_id_idx" ON "workspace_locations"("business_id");
