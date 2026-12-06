-- Finance verification separation of duty: attributable recorder/verifier identity. Additive, nullable, no backfill.
ALTER TABLE "owner_finance_actions" ADD COLUMN "completed_by_actor_id" UUID;
ALTER TABLE "owner_finance_verifications" ADD COLUMN "recorded_by_actor_id" UUID,
ADD COLUMN "independence" TEXT,
ADD COLUMN "self_attest_reason" TEXT;
ALTER TABLE "owner_finance_verifications" ADD CONSTRAINT "owner_finance_verifications_independence_check"
  CHECK ("independence" IS NULL OR "independence" IN ('INDEPENDENT','SELF_ATTESTED'));
