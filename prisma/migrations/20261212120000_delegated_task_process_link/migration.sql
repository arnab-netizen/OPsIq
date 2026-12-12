-- Additive: link a DelegatedTask to the ProcessExecutionTask (taskKey) it executes. One delegated task per source task.
ALTER TABLE "delegated_tasks" ADD COLUMN "process_execution_task_key" TEXT;
CREATE UNIQUE INDEX "delegated_tasks_workspace_id_process_execution_task_key_key" ON "delegated_tasks"("workspace_id", "process_execution_task_key");
