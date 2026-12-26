// Creates a one-time signup link, valid for 7 days.
//   pnpm invite https://your-app.workers.dev
//   pnpm invite http://localhost:8787 --local
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

const [url, flag] = process.argv.slice(2);
if (!URL.canParse(url)) {
  console.error("Usage: pnpm invite <app-url> [--local]");
  process.exit(1);
}
const token = randomBytes(32).toString("base64url");
const hash = createHash("sha256").update(token).digest("hex");
const expires = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
execFileSync(
  "pnpm",
  ["exec", "wrangler", "d1", "execute", "DB", flag === "--local" ? "--local" : "--remote", "--command",
    `INSERT INTO invites (token_hash, expires_at) VALUES ('${hash}', ${expires})`],
  { cwd: new URL("..", import.meta.url), stdio: ["ignore", "ignore", "inherit"] },
);
console.log(`Open this link to create an account (works once, expires in 7 days):\n\n${new URL(`/#invite=${token}`, url)}\n`);
