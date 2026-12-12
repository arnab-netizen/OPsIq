-- Additive: optional task type and amount on delegated tasks so membership allowedTaskTypes / authorityLimits can be enforced.
ALTER TABLE "delegated_tasks" ADD COLUMN "task_type" TEXT;
ALTER TABLE "delegated_tasks" ADD COLUMN "amount_cents" INTEGER;
