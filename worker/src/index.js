// Thin relay between the browser and Telegram. File contents, names and keys
// arrive already encrypted (see frontend/src/lib/crypto.js); this only checks
// who is asking, records where each chunk went, and streams bytes through.
import * as auth from "./auth.js";
import * as files from "./files.js";
import { HttpError, json } from "./http.js";
import { backup, cleanup, drainDeletions } from "./maintenance.js";
import * as shares from "./shares.js";

// Must match wrangler.jsonc. Not exported: a Worker entry may only export handlers.
const BACKUP_CRON = "43 19 * * *";

const ID = "([0-9a-f-]{36})";
const compile = ([method, path, handler]) => [method, new RegExp(`^${path}$`), handler];
const PUBLIC = [
  ["POST", "/api/auth/params", auth.params],
  ["POST", "/api/auth/login", auth.login],
  ["POST", "/api/auth/signup", auth.signup],
  ["POST", "/api/auth/logout", auth.logout],
  ["POST", "/api/auth/recover", auth.recover],
  ["POST", "/api/auth/recover/finish", auth.recoverFinish],
  ["POST", "/api/auth/password", auth.changePassword], // checks the session itself
  ["GET", "/api/share", shares.open], // these two check the link's token
  ["GET", "/api/share/chunks/(\\d{1,6})", shares.getChunk],
].map(compile);
const PRIVATE = [
  ["GET", "/api/me", (request, env, user) => json({ username: user.username })],
  ["GET", "/api/files", files.list],
  ["POST", "/api/files", files.create],
  ["GET", `/api/files/${ID}`, files.details],
  ["PATCH", `/api/files/${ID}`, files.updateMeta],
  ["DELETE", `/api/files/${ID}`, files.remove],
  ["POST", `/api/files/${ID}/complete`, files.complete],
  ["PUT", `/api/files/${ID}/chunks/(\\d{1,6})`, files.putChunk],
  ["GET", `/api/files/${ID}/chunks/(\\d{1,6})`, files.getChunk],
  ["GET", "/api/shares", shares.list],
  ["POST", "/api/shares", shares.create],
  ["DELETE", "/api/shares/([0-9a-f]{64})", shares.remove],
].map(compile);

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const { method } = request;

  // The cookie is SameSite=Strict already; this also stops sibling sites.
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  if (method !== "GET" && (site ? site !== "same-origin" : origin && origin !== url.origin)) {
    throw new HttpError(403, "Cross-site request blocked");
  }

  for (const [m, path, handler] of PUBLIC) {
    const match = m === method && url.pathname.match(path);
    if (match) return handler(request, env, ...match.slice(1));
  }
  const user = await auth.requireUser(request, env);
  for (const [m, path, handler] of PRIVATE) {
    const match = m === method && url.pathname.match(path);
    if (!match) continue;
    const response = handler(request, env, user, ...match.slice(1));
    if (handler === files.putChunk) ctx.waitUntil(Promise.resolve(response).catch(() => {}));
    if (handler === files.remove) {
      ctx.waitUntil(Promise.resolve(response).then(() => drainDeletions(env)).catch(() => {}));
    }
    return await response;
  }
  throw new HttpError(404, "Not found");
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message, ...err.extra }, err.status);
      console.error(err);
      return json({ error: "Something went wrong on the server" }, 500);
    }
  },

  async scheduled(event, env) {
    if (event.cron === BACKUP_CRON) return backup(env);
    await cleanup(env);
    await drainDeletions(env);
  },
};
