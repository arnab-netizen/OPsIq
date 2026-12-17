-- Additive, nullable: declared money exposure of an approval request, used to bound delegated approval grants.
ALTER TABLE "owner_approval_requests" ADD COLUMN "amount_cents" BIGINT;
ALTER TABLE "owner_approval_requests" ADD CONSTRAINT "owner_approval_requests_amount_nonneg" CHECK ("amount_cents" IS NULL OR "amount_cents" >= 0);
