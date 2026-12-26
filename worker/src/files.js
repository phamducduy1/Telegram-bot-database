import { HttpError, json, now, readJson } from "./http.js";
import { DEFAULT_BACKEND, backend } from "./storage/index.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const WRAPPED = /^[A-Za-z0-9_-]{80}$/;
const META = /^[A-Za-z0-9_-]{38,8000}$/;
const OVERHEAD = 28; // IV + GCM tag added to every chunk
const MAX_CHUNK = 19 * 1024 * 1024;
const MAX_CHUNKS = 100_000;

async function ownFile(env, user, id) {
  const file = await env.DB.prepare("SELECT * FROM files WHERE id = ? AND user_id = ?").bind(id, user.id).first();
  if (!file) throw new HttpError(404, "File not found");
  return file;
}

export async function list(request, env, user) {
  const { results } = await env.DB.prepare(
    `SELECT id, status, key_wrapped, meta, size, chunk_size, chunk_count, created_at
     FROM files WHERE user_id = ? ORDER BY created_at DESC`,
  )
    .bind(user.id)
    .all();
  return json({ files: results });
}

export async function create(request, env, user) {
  const b = await readJson(request, {
    id: UUID,
    key_wrapped: WRAPPED,
    meta: META,
    chunk_size: [1024, MAX_CHUNK],
  });
  const t = now();
  // Repeating a create whose reply got lost is fine; taking over an ID is not.
  await env.DB.prepare(
    `INSERT OR IGNORE INTO files (id, user_id, status, key_wrapped, meta, chunk_size, created_at, updated_at)
     VALUES (?, ?, 'uploading', ?, ?, ?, ?, ?)`,
  )
    .bind(b.id, user.id, b.key_wrapped, b.meta, b.chunk_size, t, t)
    .run();
  const file = await env.DB.prepare("SELECT user_id, key_wrapped FROM files WHERE id = ?").bind(b.id).first();
  if (file.user_id !== user.id || file.key_wrapped !== b.key_wrapped) throw new HttpError(409, "File ID already exists");
  return json({ ok: true }, 201);
}

export async function details(request, env, user, id) {
  await ownFile(env, user, id);
  const { results } = await env.DB.prepare("SELECT idx FROM chunks WHERE file_id = ? ORDER BY idx").bind(id).all();
  return json({ received: results.map((r) => r.idx) });
}

export async function putChunk(request, env, user, id, index) {
  const file = await ownFile(env, user, id);
  if (file.status !== "uploading") throw new HttpError(409, "File is already complete");
  const idx = Number(index);
  const length = Number(request.headers.get("content-length"));
  if (idx >= MAX_CHUNKS) throw new HttpError(400, "Too many chunks");
  if (!request.body || !(length > OVERHEAD) || length > file.chunk_size + OVERHEAD) {
    throw new HttpError(400, "Invalid chunk size");
  }

  const ref = JSON.stringify(await backend(DEFAULT_BACKEND).put(env, request.body, length, `${id}.${idx}`));

  // The file may have been deleted, or this chunk stored by an earlier attempt
  // whose reply got lost. Then the copy we just made is surplus.
  const [inserted, , existing] = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO chunks (file_id, idx, backend, ref, size)
       SELECT id, ?, ?, ?, ? FROM files WHERE id = ? AND status = 'uploading'`,
    ).bind(idx, DEFAULT_BACKEND, ref, length, id),
    env.DB.prepare("UPDATE files SET updated_at = ? WHERE id = ?").bind(now(), id),
    env.DB.prepare("SELECT 1 FROM chunks WHERE file_id = ? AND idx = ?").bind(id, idx),
  ]);
  if (!inserted.meta.changes) {
    await env.DB.prepare("INSERT INTO deletions (backend, ref) VALUES (?, ?)").bind(DEFAULT_BACKEND, ref).run();
    if (!existing.results.length) throw new HttpError(404, "File not found");
  }
  return json({ ok: true });
}

export async function getChunk(request, env, user, id, index) {
  const chunk = await env.DB.prepare(
    `SELECT c.backend, c.ref, c.size FROM chunks c JOIN files f ON f.id = c.file_id
     WHERE c.file_id = ? AND c.idx = ? AND f.user_id = ?`,
  )
    .bind(id, Number(index), user.id)
    .first();
  if (!chunk) throw new HttpError(404, "Chunk not found");
  return sendChunk(env, chunk);
}

export async function sendChunk(env, chunk) {
  const res = await backend(chunk.backend).get(env, JSON.parse(chunk.ref));
  return new Response(res.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(chunk.size),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function complete(request, env, user, id) {
  const b = await readJson(request, {
    meta: META,
    size: [0, Number.MAX_SAFE_INTEGER],
    chunk_count: [0, MAX_CHUNKS],
  });
  const file = await ownFile(env, user, id);
  if (file.status === "ready") return json({ ok: true });

  // Only a file with every byte accounted for is ever listed as ready.
  const got = await env.DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(MAX(idx), -1) AS last, COALESCE(SUM(size), 0) AS bytes FROM chunks WHERE file_id = ?",
  )
    .bind(id)
    .first();
  if (
    got.n !== b.chunk_count ||
    got.last !== b.chunk_count - 1 ||
    got.bytes !== b.size + b.chunk_count * OVERHEAD
  ) {
    throw new HttpError(409, "Some chunks are missing");
  }
  await env.DB.prepare(
    `UPDATE files SET status = 'ready', meta = ?, size = ?, chunk_count = ?, updated_at = ?
     WHERE id = ? AND status = 'uploading'`,
  )
    .bind(b.meta, b.size, b.chunk_count, now(), id)
    .run();
  return json({ ok: true });
}

export async function updateMeta(request, env, user, id) {
  const { meta } = await readJson(request, { meta: META });
  const { meta: result } = await env.DB.prepare(
    "UPDATE files SET meta = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'ready'",
  )
    .bind(meta, now(), id, user.id)
    .run();
  if (!result.changes) throw new HttpError(404, "File not found");
  return json({ ok: true });
}

export const deleteFileStatements = (env, id) => [
  env.DB.prepare("INSERT INTO deletions (backend, ref) SELECT backend, ref FROM chunks WHERE file_id = ?").bind(id),
  env.DB.prepare("DELETE FROM chunks WHERE file_id = ?").bind(id),
  env.DB.prepare("DELETE FROM shares WHERE file_id = ?").bind(id),
  env.DB.prepare("DELETE FROM files WHERE id = ?").bind(id),
];

export async function remove(request, env, user, id) {
  await ownFile(env, user, id);
  await env.DB.batch(deleteFileStatements(env, id));
  return json({ ok: true });
}
