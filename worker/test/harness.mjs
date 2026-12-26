// Runs the real Worker locally with a throwaway database and fake Telegram.
// Uses --env-file so the real secrets in .dev.vars are never loaded.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMock } from "./mock-telegram.mjs";

const cwd = new URL("..", import.meta.url).pathname;
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" };
const freePort = () =>
  new Promise((ok) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

// Safari only keeps secure cookies over HTTPS, even on localhost.
export async function start({ https = false } = {}) {
  if (https) process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"; // self-signed
  const dir = mkdtempSync(join(process.env.TEST_DIR || tmpdir(), "storage-test-"));
  const mock = await startMock(join(dir, "telegram"));
  const BACKUP_KEY = randomBytes(32).toString("hex");
  const envFile = join(dir, "vars");
  writeFileSync(envFile, `TELEGRAM_BOT_TOKEN=test\nTELEGRAM_CHAT_ID=-100\nSERVER_SECRET=test\nBACKUP_KEY=${BACKUP_KEY}\n`);
  const state = join(dir, "state");
  const d1 = (args, persist = state) =>
    execFileSync("pnpm", ["exec", "wrangler", "d1", ...args, "--local", "--persist-to", persist], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  d1(["migrations", "apply", "DB"]);
  const token = randomBytes(32).toString("base64url");
  const tokens = [token, randomBytes(32).toString("base64url")];
  const rows = tokens.map((t) => `('${createHash("sha256").update(t).digest("hex")}', 9999999999)`);
  d1(["execute", "DB", "--command", `INSERT INTO invites (token_hash, expires_at) VALUES ${rows.join(", ")}`]);

  const port = await freePort();
  const child = spawn(
    "pnpm",
    ["exec", "wrangler", "dev", "--local-protocol", https ? "https" : "http", "--port", String(port), "--inspector-port", String(await freePort()), "--persist-to", state, "--env-file", envFile, "--var", `TELEGRAM_API:${mock.url}`],
    { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const url = `${https ? "https" : "http"}://localhost:${port}`;
  const stop = () => {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
    mock.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  // Don't leave a server behind when a test run is interrupted.
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => (stop(), process.exit(1)));
  for (let i = 0; ; i++) {
    if (await fetch(`${url}/api/me`).then((r) => r.status === 401, () => false)) break;
    if (i > 120) {
      stop();
      throw new Error(`Worker didn't start:\n${log}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return {
    url, mock, stop, dir, d1, BACKUP_KEY, invites: tokens, log: () => log,
    cron: (expr) => fetch(`${url}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(expr)}`),
  };
}
