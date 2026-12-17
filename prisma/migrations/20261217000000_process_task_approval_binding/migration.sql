-- Additive, nullable: approval-to-execution binding on process_execution_tasks.
-- Legacy APPROVED rows keep NULL and fail closed at START (owner re-approves); no data is rewritten.
ALTER TABLE "process_execution_tasks"
  ADD COLUMN "approved_exposure_cents" BIGINT,
  ADD COLUMN "approved_at" TIMESTAMP(3),
  ADD COLUMN "approved_by_user_id" UUID,
  ADD COLUMN "approval_binding_hash" TEXT;
