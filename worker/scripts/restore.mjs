// Turns an encrypted backup from the Telegram chat into SQL for an EMPTY database.
//   node scripts/restore.mjs storage-backup-2026-01-31.bin > restore.sql
//   pnpm wrangler d1 migrations apply DB --remote
//   pnpm wrangler d1 execute DB --remote --file restore.sql
// Needs BACKUP_KEY in .dev.vars or the environment.
import { createDecipheriv } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const vars = new URL("../.dev.vars", import.meta.url);
const hex =
  process.env.BACKUP_KEY ||
  (existsSync(vars) && readFileSync(vars, "utf8").match(/^BACKUP_KEY="?([0-9a-f]{64})/m)?.[1]);
if (!process.argv[2] || !hex) {
  console.error("Usage: node scripts/restore.mjs <backup.bin>   (with BACKUP_KEY set)");
  process.exit(1);
}
const data = readFileSync(process.argv[2]);
const decipher = createDecipheriv("aes-256-gcm", Buffer.from(hex, "hex"), data.subarray(0, 12));
decipher.setAuthTag(data.subarray(-16));
const text = Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString();

const [head, ...lines] = text.split("\n").map((l) => JSON.parse(l));
if (head.version !== 1) throw new Error(`Unknown backup version ${head.version}`);
const quote = (v) => (typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
for (const [table, rows] of lines) {
  const columns = head.tables[table].join(", ");
  for (const row of rows) console.log(`INSERT INTO ${table} (${columns}) VALUES (${row.map(quote).join(", ")});`);
}
