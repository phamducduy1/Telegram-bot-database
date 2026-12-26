import { deleteFileStatements } from "./files.js";
import { now } from "./http.js";
import { DEFAULT_BACKEND, backend } from "./storage/index.js";

const ABANDONED_SECONDS = 7 * 24 * 3600;
const MAX_ATTEMPTS = 10;
const KEEP_BACKUPS = 7;
const PAGE = 1000;

// Deletes queued remote chunks. Small enough for one free-plan invocation.
export async function drainDeletions(env) {
  const { results } = await env.DB.prepare(
    "SELECT id, backend, ref FROM deletions WHERE attempts < ? ORDER BY attempts, id LIMIT 100",
  )
    .bind(MAX_ATTEMPTS)
    .all();
  for (const [name, rows] of Map.groupBy(results, (r) => r.backend)) {
    const done = await backend(name).remove(env, rows.map((r) => JSON.parse(r.ref)));
    const ids = (ok) => JSON.stringify(rows.filter((_, i) => done[i] === ok).map((r) => r.id));
    await env.DB.batch([
      env.DB.prepare("DELETE FROM deletions WHERE id IN (SELECT value FROM json_each(?))").bind(ids(true)),
      env.DB.prepare("UPDATE deletions SET attempts = attempts + 1 WHERE id IN (SELECT value FROM json_each(?))").bind(ids(false)),
    ]);
  }
}

export async function cleanup(env) {
  const t = now();
  await env.DB.batch(
    ["sessions", "invites", "login_attempts", "shares"].map((table) =>
      env.DB.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).bind(t),
    ),
  );
  const { results } = await env.DB.prepare(
    "SELECT id FROM files WHERE status = 'uploading' AND updated_at < ? LIMIT 10",
  )
    .bind(t - ABANDONED_SECONDS)
    .all();
  if (results.length) await env.DB.batch(results.flatMap(({ id }) => deleteFileStatements(env, id)));
}

// Sends an encrypted copy of the database to the chat. Format: 12-byte IV +
// AES-256-GCM of one JSON array per line: [table, [row, ...]]. SQLite builds the
// JSON to save CPU here. Restore with scripts/restore.mjs. Share links are
// left out: they are temporary and can be made again.
const TABLES = {
  users: ["id", "username", "salt", "iterations", "auth_hash", "master_wrapped", "recovery_hash", "master_recovery", "created_at"],
  files: ["id", "user_id", "status", "key_wrapped", "meta", "size", "chunk_size", "chunk_count", "created_at", "updated_at"],
  chunks: ["file_id", "idx", "backend", "ref", "size"],
};
const ORDER = { users: "id", files: "id", chunks: "file_id, idx" };

export async function backup(env) {
  // One batch is one transaction, so the tables always match each other.
  const counts = await env.DB.batch(
    Object.keys(TABLES).map((t) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`)),
  );
  const statements = Object.entries(TABLES).flatMap(([table, columns], i) => {
    // One spare page, in case rows were added since the count.
    const pages = Math.ceil(counts[i].results[0].n / PAGE) + 1;
    return Array.from({ length: pages }, (_, page) =>
      env.DB.prepare(
        `SELECT json_array('${table}', json_group_array(json_array(${columns.join(", ")}))) AS line
         FROM (SELECT * FROM ${table} ORDER BY ${ORDER[table]} LIMIT ${PAGE} OFFSET ${page * PAGE})`,
      ),
    );
  });
  const pages = await env.DB.batch(statements);
  const text = [JSON.stringify({ version: 1, tables: TABLES }), ...pages.map((p) => p.results[0].line)].join("\n");

  const key = await crypto.subtle.importKey("raw", Uint8Array.fromHex(env.BACKUP_KEY), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  const blob = new Blob([iv, sealed]);

  const name = `storage-backup-${new Date().toISOString().slice(0, 10)}.bin`;
  const ref = await backend(DEFAULT_BACKEND).put(env, blob.stream(), blob.size, name);
  const old = "SELECT id FROM backups ORDER BY id DESC LIMIT -1 OFFSET " + KEEP_BACKUPS;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO backups (backend, ref, created_at) VALUES (?, ?, ?)").bind(DEFAULT_BACKEND, JSON.stringify(ref), now()),
    env.DB.prepare(`INSERT INTO deletions (backend, ref) SELECT backend, ref FROM backups WHERE id IN (${old})`),
    env.DB.prepare(`DELETE FROM backups WHERE id IN (${old})`),
  ]);
}
