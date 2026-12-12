-- DelegatedTask.amount_cents: INTEGER (max ~2.1e9) cannot hold the API maximum (1e11 cents); widen to BIGINT like every other cents column. Lossless widening; column is nullable and new in 20261212040000 (unapplied in production).
ALTER TABLE "delegated_tasks" ALTER COLUMN "amount_cents" TYPE BIGINT;
