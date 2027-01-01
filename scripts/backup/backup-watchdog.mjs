// CLI for scripts/lib/backup-health.mjs. Read-only. Exit 0 only when BACKUP_HEALTH=OK; any finding or uncertainty exits 1.
//   GITHUB_TOKEN (read-only workflow token) GITHUB_REPOSITORY=<owner/repo> node scripts/backup/backup-watchdog.mjs
import { runWatchdog, formatReport } from "../lib/backup-health.mjs";

const result = await runWatchdog();
console.log(formatReport(result));
process.exit(result.verdict === "OK" ? 0 : 1);
