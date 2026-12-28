# DB Verification job capacity (`ci.yml` `db-verify`)

Status: owner-authorised 2026-12-28. Scope: the `db-verify` job cap only. No step, proof, classifier rule,
branch-protection requirement, database isolation control or failure condition was changed.

## Measured evidence (GitHub Actions, `ubuntu-latest`)

| Run | Head context | Result | Job time | `Run DB test suite` |
|---|---|---|---|---|
| 52142195818 | PR #757, earlier head | success | 32m 46s | 1559 s |
| 52136504830 | PR #755 | cancelled by the 40-minute cap | 40m 07s | 1927 s |
| 52255732930 | PR #757, head `e520d770f` | cancelled by the 40-minute cap | 40m 12s | 1997 s |

What executed in the two cancelled runs (from the job step records; nothing below is counted as passed unless it
says success):

- 52136504830: every step through the GSC ingestion role proof succeeded; the PgBouncer proof was **cancelled
  mid-step**.
- 52255732930: every step through the QBO erasure proof succeeded; the runtime least-privilege role proof was
  **cancelled mid-step**; the GSC ingestion role proof and the PgBouncer proof were **skipped and never executed**.
  They are not "passed".

In both cancelled runs the only non-success outcomes were the cancellation at the cap and its consequences; no
test failed on its merits. `branch-protection` correctly failed closed.

## What the change does and does not do

- It raises the job cap from 40 to 55 minutes so the cap no longer decides the result. Typical step overhead outside
  the DB suite is about 6.5 to 7.5 minutes (earlier green run: 32m 46s total with a 1559 s suite), so a 2000 s suite
  now has roughly 15 minutes of headroom instead of about 0.
- It does **not** explain or fix the variance in the DB suite step (1559 s to 1997 s on shared runners). Candidate
  causes are runner variability, test growth, database setup and contention. None is established; the next step is
  per-file and per-step measurement before any optimisation is proposed.
- It does not weaken any gate: all mandatory proofs still run, still fail closed, and still block merge.
