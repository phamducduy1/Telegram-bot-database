import { HttpError, json, now, readJson, sha256 } from "./http.js";

const COOKIE = "__Host-session";
const SESSION_SECONDS = 30 * 24 * 3600;
const THROTTLE_SECONDS = 15 * 60;
const MAX_FAILURES = { ip: 20, user: 100 };

const USERNAME = /^[a-z0-9][a-z0-9_.-]{1,31}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/; // 32 bytes
const WRAPPED = /^[A-Za-z0-9_-]{80}$/; // IV + 32 bytes + tag
const PASSWORD_SHAPE = {
  salt: /^[A-Za-z0-9_-]{22}$/,
  iterations: [600_000, 10_000_000],
  auth: KEY,
  master_wrapped: WRAPPED,
};

// --- Sessions -------------------------------------------------------------

const cookie = (value, maxAge) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

function sessionToken(request) {
  const match = (request.headers.get("cookie") || "").match(/(?:^|;\s*)__Host-session=([A-Za-z0-9_-]{43})(?:;|$)/);
  return match?.[1];
}

async function newSession(userId) {
  const token = crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: "base64url", omitPadding: true });
  return {
    header: { "set-cookie": cookie(token, SESSION_SECONDS) },
    params: [await sha256(token), userId, now() + SESSION_SECONDS],
  };
}

const insertSession = (env, params) =>
  env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(...params);

export async function requireUser(request, env) {
  const token = sessionToken(request);
  const user =
    token &&
    (await env.DB.prepare(
      `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
      .bind(await sha256(token), now())
      .first());
  if (!user) throw new HttpError(401, "Please log in");
  return user;
}

// --- Throttling -----------------------------------------------------------

const throttleKeys = (request, username) => [
  `ip:${request.headers.get("cf-connecting-ip") || "local"}`,
  `user:${username}`,
];

async function checkThrottle(env, keys) {
  const { results } = await env.DB.prepare(
    "SELECT key, failures FROM login_attempts WHERE key IN (?, ?) AND expires_at > ?",
  )
    .bind(...keys, now())
    .all();
  if (results.some((r) => r.failures >= MAX_FAILURES[r.key.split(":")[0]])) {
    throw new HttpError(429, "Too many failed attempts. Try again in 15 minutes.");
  }
}

async function fail(env, keys, message) {
  const t = now();
  await env.DB.batch(
    keys.map((key) =>
      env.DB.prepare(
        `INSERT INTO login_attempts (key, failures, expires_at) VALUES (?1, 1, ?2)
         ON CONFLICT (key) DO UPDATE SET
           failures = CASE WHEN expires_at > ?3 THEN failures + 1 ELSE 1 END,
           expires_at = CASE WHEN expires_at > ?3 THEN expires_at ELSE ?2 END`,
      ).bind(key, t + THROTTLE_SECONDS, t),
    ),
  );
  throw new HttpError(401, message);
}

// --- Routes ---------------------------------------------------------------

export async function params(request, env) {
  const { username } = await readJson(request, { username: USERNAME });
  const user = await env.DB.prepare("SELECT salt, iterations FROM users WHERE username = ?").bind(username).first();
  if (user) return json(user);
  // Unknown names get a stable fake salt, so this can't be used to list users.
  const fake = Uint8Array.fromHex((await sha256(`${env.SERVER_SECRET}:${username}`)).slice(0, 32));
  return json({ salt: fake.toBase64({ alphabet: "base64url", omitPadding: true }), iterations: 600_000 });
}

export async function login(request, env) {
  const { username, auth } = await readJson(request, { username: USERNAME, auth: KEY });
  const keys = throttleKeys(request, username);
  await checkThrottle(env, keys);

  const user = await env.DB.prepare("SELECT id, auth_hash, master_wrapped FROM users WHERE username = ?")
    .bind(username)
    .first();
  if ((await sha256(auth)) !== user?.auth_hash) await fail(env, keys, "Wrong username or password");

  const session = await newSession(user.id);
  await insertSession(env, session.params).run();
  return json({ username, master_wrapped: user.master_wrapped }, 200, session.header);
}

export async function signup(request, env) {
  const b = await readJson(request, {
    invite: KEY,
    username: USERNAME,
    ...PASSWORD_SHAPE,
    recovery_auth: KEY,
    master_recovery: WRAPPED,
  });
  const invite = await sha256(b.invite);
  const id = crypto.randomUUID();
  const session = await newSession(id);
  const t = now();

  const valid = await env.DB.prepare("SELECT 1 FROM invites WHERE token_hash = ? AND expires_at > ?")
    .bind(invite, t)
    .first();
  if (!valid) throw new HttpError(403, "This invite link is invalid, used or expired");

  try {
    // One transaction. If a second signup raced us to the invite, no user row
    // is inserted and the session's foreign key makes the whole batch fail.
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, username, salt, iterations, auth_hash, master_wrapped,
                            recovery_hash, master_recovery, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM invites WHERE token_hash = ?)`,
      ).bind(
        id, b.username, b.salt, b.iterations, await sha256(b.auth), b.master_wrapped,
        await sha256(b.recovery_auth), b.master_recovery, t, invite,
      ),
      env.DB.prepare("DELETE FROM invites WHERE token_hash = ?").bind(invite),
      insertSession(env, session.params),
    ]);
  } catch (err) {
    if (/UNIQUE/i.test(err.message)) throw new HttpError(409, "That username is taken");
    if (/FOREIGN KEY/i.test(err.message)) throw new HttpError(403, "This invite link was already used");
    throw err;
  }
  return json({ username: b.username }, 201, session.header);
}

export async function logout(request, env) {
  const token = sessionToken(request);
  if (token) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  }
  return json({ ok: true }, 200, { "set-cookie": cookie("", 0) });
}

// Replaces the password, signs out every device and signs this one back in.
async function setPassword(env, userId, b) {
  const session = await newSession(userId);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET salt = ?, iterations = ?, auth_hash = ?, master_wrapped = ? WHERE id = ?").bind(
      b.salt, b.iterations, await sha256(b.auth), b.master_wrapped, userId,
    ),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
    insertSession(env, session.params),
  ]);
  return json({ ok: true }, 200, session.header);
}

export async function changePassword(request, env) {
  const user = await requireUser(request, env);
  const b = await readJson(request, { current_auth: KEY, ...PASSWORD_SHAPE });
  const keys = throttleKeys(request, user.username);
  await checkThrottle(env, keys);
  const row = await env.DB.prepare("SELECT auth_hash FROM users WHERE id = ?").bind(user.id).first();
  if ((await sha256(b.current_auth)) !== row.auth_hash) {
    // 403, not 401: the session itself is still fine.
    await fail(env, keys, "").catch(() => {});
    throw new HttpError(403, "Current password is wrong");
  }
  return setPassword(env, user.id, b);
}

async function checkRecovery(request, env, b) {
  const keys = throttleKeys(request, b.username);
  await checkThrottle(env, keys);
  const user = await env.DB.prepare("SELECT id, recovery_hash, master_recovery FROM users WHERE username = ?")
    .bind(b.username)
    .first();
  if ((await sha256(b.recovery_auth)) !== user?.recovery_hash) {
    await fail(env, keys, "Wrong username or recovery key");
  }
  return user;
}

export async function recover(request, env) {
  const b = await readJson(request, { username: USERNAME, recovery_auth: KEY });
  const user = await checkRecovery(request, env, b);
  return json({ master_recovery: user.master_recovery });
}

export async function recoverFinish(request, env) {
  const b = await readJson(request, { username: USERNAME, recovery_auth: KEY, ...PASSWORD_SHAPE });
  const user = await checkRecovery(request, env, b);
  return setPassword(env, user.id, b);
}
