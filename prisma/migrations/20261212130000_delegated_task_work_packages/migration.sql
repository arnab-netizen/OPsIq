-- Additive/relaxing: a source task may be broken into several work packages (one DelegatedTask each).
ALTER TABLE "delegated_tasks" ADD COLUMN "work_package_key" TEXT NOT NULL DEFAULT '';
ALTER TABLE "delegated_tasks" ADD COLUMN "depends_on_package_keys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
DROP INDEX "delegated_tasks_workspace_id_process_execution_task_key_key";
CREATE UNIQUE INDEX "delegated_tasks_workspace_id_process_execution_task_key_work_package_key_key" ON "delegated_tasks"("workspace_id", "process_execution_task_key", "work_package_key");

-- Work-package plan version: the approved breakdown and its hash live on the WorkOrder (PLANNING = not executable, ACTIVE = complete and approved).
ALTER TABLE "work_orders" ADD COLUMN "plan" JSONB, ADD COLUMN "plan_hash" TEXT;
