-- Additive, nullable: owner-recorded authoritative exposure on finance and budget actions.
-- NULL = unknown (never zero). No existing row is rewritten.
ALTER TABLE "owner_finance_actions"
  ADD COLUMN "exposure_cents" BIGINT,
  ADD COLUMN "exposure_recorded_by" UUID,
  ADD COLUMN "exposure_recorded_at" TIMESTAMP(3);
ALTER TABLE "owner_budget_actions"
  ADD COLUMN "exposure_cents" BIGINT,
  ADD COLUMN "exposure_recorded_by" UUID,
  ADD COLUMN "exposure_recorded_at" TIMESTAMP(3);
