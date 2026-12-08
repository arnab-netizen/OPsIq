-- Optional owner-linked process-execution task for a proof (learning-gate proof source). Additive, nullable, no backfill.
ALTER TABLE "proofs" ADD COLUMN "process_execution_task_id" UUID;
CREATE INDEX "proofs_workspace_id_process_execution_task_id_idx" ON "proofs"("workspace_id", "process_execution_task_id");
