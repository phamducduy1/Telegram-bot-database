import { sendChunk } from "./files.js";
import { HttpError, json, now, readJson, sha256 } from "./http.js";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DAY = 24 * 3600;
const MAX_JSON = 300 * 1024; // room for a 200 KB text once encrypted

// --- For the owner ----------------------------------------------------------

export async function list(request, env, user) {
  const { results } = await env.DB.prepare(
    `SELECT id, file_id, owner_info, created_at, expires_at FROM shares
     WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC`,
  )
    .bind(user.id, now())
    .all();
  return json({ shares: results });
}

export async function create(request, env, user) {
  const b = await readJson(
    request,
    {
      token: TOKEN,
      file_id: /^([0-9a-f-]{36})?$/, // empty for a text
      sealed: /^[A-Za-z0-9_-]{38,280000}$/,
      owner_info: /^[A-Za-z0-9_-]{38,4000}$/,
      days: [1, 30],
    },
    MAX_JSON,
  );
  const id = await sha256(b.token);
  const t = now();
  const values = [id, user.id, b.sealed, b.owner_info, t, t + b.days * DAY];
  const insert = "INSERT INTO shares (id, user_id, sealed, owner_info, created_at, expires_at, file_id)";
  const { meta } = await (b.file_id
    ? env.DB.prepare(`${insert} SELECT ?, ?, ?, ?, ?, ?, id FROM files WHERE id = ? AND user_id = ? AND status = 'ready'`)
        .bind(...values, b.file_id, user.id)
    : env.DB.prepare(`${insert} VALUES (?, ?, ?, ?, ?, ?, NULL)`).bind(...values)
  ).run();
  if (!meta.changes) throw new HttpError(404, "File not found");
  return json({ id }, 201);
}

export async function remove(request, env, user, id) {
  const { meta } = await env.DB.prepare("DELETE FROM shares WHERE id = ? AND user_id = ?").bind(id, user.id).run();
  if (!meta.changes) throw new HttpError(404, "Link not found");
  return json({ ok: true });
}

// --- For anyone with the link -------------------------------------------------

// The token travels in a header so that it stays out of URLs and request logs.
async function shareId(request) {
  const token = request.headers.get("x-share-token") ?? "";
  if (!TOKEN.test(token)) throw new HttpError(404, GONE);
  return sha256(token);
}
const GONE = "This link doesn't exist, has expired or was removed";

export async function open(request, env) {
  const share = await env.DB.prepare(
    `SELECT s.sealed, s.expires_at, f.id AS file_id, f.meta, f.chunk_size
     FROM shares s LEFT JOIN files f ON f.id = s.file_id
     WHERE s.id = ? AND s.expires_at > ?`,
  )
    .bind(await shareId(request), now())
    .first();
  if (!share) throw new HttpError(404, GONE);
  return json(share);
}

export async function getChunk(request, env, index) {
  const chunk = await env.DB.prepare(
    `SELECT c.backend, c.ref, c.size FROM shares s JOIN chunks c ON c.file_id = s.file_id
     WHERE s.id = ? AND s.expires_at > ? AND c.idx = ?`,
  )
    .bind(await shareId(request), now(), Number(index))
    .first();
  if (!chunk) throw new HttpError(404, GONE);
  return sendChunk(env, chunk);
}
