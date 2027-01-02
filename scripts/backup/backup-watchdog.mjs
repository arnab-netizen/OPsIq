// CLI for scripts/lib/backup-health.mjs. Read-only. Exit 0 only when BACKUP_HEALTH=OK; WARN and FAIL both exit 1 so the scheduled run alerts the owner.
//   GITHUB_TOKEN (read-only workflow token) GITHUB_REPOSITORY=<owner/repo> [OPSIQ_RESTORE_ATTESTATION_AT=<ISO time of an owner-witnessed restore>] node scripts/backup/backup-watchdog.mjs
import { runWatchdog, formatReport } from "../lib/backup-health.mjs";

const result = await runWatchdog();
console.log(formatReport(result));
process.exit(result.verdict === "OK" ? 0 : 1);
