import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import * as c from "../../frontend/src/lib/crypto.js";
import { start } from "./harness.mjs";

let app;
let alice;
let bob;
before(async () => (app = await start()));
after(() => app?.stop());

function client() {
  let cookie = "";
  return async (method, path, body, headers = {}) => {
    const raw = body instanceof Blob;
    const res = await fetch(app.url + path, {
      method,
      headers: { cookie, ...(body && !raw ? { "content-type": "application/json" } : {}), ...headers },
      body: raw ? body : body && JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const isJson = res.headers.get("content-type")?.includes("json");
    return { status: res.status, set, body: isJson ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
  };
}

async function signup(username, password, invite) {
  const call = client();
  const master = c.newMasterKey();
  const recoveryKey = c.newRecoveryKey();
  const body = {
    invite, username,
    ...(await c.passwordCredentials(password, master)),
    ...(await c.recoveryCredentials(recoveryKey, master)),
  };
  return { call, body, master, recoveryKey, username, key: await c.importMaster(master), res: await call("POST", "/api/auth/signup", body) };
}

async function login(username, password) {
  const call = client();
  const { body: p } = await call("POST", "/api/auth/params", { username });
  const { auth, wrapKey } = await c.derivePassword(password, p.salt, p.iterations);
  return { call, auth, wrapKey, res: await call("POST", "/api/auth/login", { username, auth }) };
}

const CS = 64 * 1024;
async function newFile(user, chunk_size = CS) {
  const id = crypto.randomUUID();
  const { key, key_wrapped } = await c.createFileKey(user.key, id);
  const meta = await c.sealMeta(key, id, { name: "x" });
  const res = await user.call("POST", "/api/files", { id, key_wrapped, meta, chunk_size });
  assert.equal(res.status, 201);
  return { id, key, meta, put: async (i, data) => user.call("PUT", `/api/files/${id}/chunks/${i}`, await c.sealChunk(key, id, i, data)) };
}
const bytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const finish = (user, f, size, chunk_count) => user.call("POST", `/api/files/${f.id}/complete`, { meta: f.meta, size, chunk_count });

test("invites create separate accounts and work once", async () => {
  alice = await signup("alice", "correct horse", app.invites[0]);
  assert.equal(alice.res.status, 201);
  assert.match(alice.res.set, /HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await signup("mallory", "whatever 123", app.invites[0])).res.status, 403);
  assert.equal((await signup("alice", "whatever 123", app.invites[1])).res.status, 409);
  bob = await signup("bob", "battery staple", app.invites[1]); // a failed signup must not burn it
  assert.equal(bob.res.status, 201);
});

test("login unwraps the same master key; wrong passwords and unknown users look alike", async () => {
  const ok = await login("alice", "correct horse");
  assert.equal(ok.res.status, 200);
  assert.deepEqual(await c.unwrapMaster(ok.wrapKey, ok.res.body.master_wrapped), alice.master);
  const wrong = await login("alice", "nope");
  const nobody = await login("nobody", "nope");
  assert.equal(wrong.res.status, 401);
  assert.deepEqual(wrong.res.body, nobody.res.body);
  const again = await client()("POST", "/api/auth/params", { username: "nobody" });
  const same = await client()("POST", "/api/auth/params", { username: "nobody" });
  assert.deepEqual(again.body, same.body);
});

test("everything private needs a login, and other sites are blocked", async () => {
  const anon = client();
  const id = crypto.randomUUID();
  for (const [m, p] of [["GET", "/api/files"], ["POST", "/api/files"], ["GET", `/api/files/${id}`], ["DELETE", `/api/files/${id}`], ["GET", `/api/files/${id}/chunks/0`], ["PUT", `/api/files/${id}/chunks/0`]]) {
    assert.equal((await anon(m, p)).status, 401, `${m} ${p}`);
  }
  const evil = { "sec-fetch-site": "cross-site" };
  assert.equal((await alice.call("POST", "/api/auth/logout", {}, evil)).status, 403);
});

test("chunks round-trip and Telegram only sees ciphertext", async () => {
  const f = await newFile(alice);
  const a = new Uint8Array(CS).fill(65);
  const b = bytes(1234);
  assert.equal((await f.put(1, b)).status, 200); // out of order
  assert.equal((await finish(alice, f, CS + 1234, 2)).status, 409); // chunk 0 missing
  assert.equal((await f.put(0, a)).status, 200);
  assert.equal((await finish(alice, f, CS + 1233, 2)).status, 409); // wrong size
  assert.equal((await finish(alice, f, CS + 1234, 2)).status, 200);
  assert.equal((await f.put(0, a)).status, 409); // finished files are frozen

  const got = await alice.call("GET", `/api/files/${f.id}/chunks/0`);
  assert.deepEqual(await c.openChunk(f.key, f.id, 0, got.body), a);
  await assert.rejects(c.openChunk(f.key, f.id, 1, got.body)); // swapped chunks are caught
  for (const id of app.mock.stored()) assert.ok(!app.mock.read(id).includes(Buffer.alloc(32, 65)));
});

test("users can't reach each other's files", async () => {
  const f = await newFile(alice);
  await f.put(0, bytes(10));
  assert.deepEqual((await bob.call("GET", "/api/files")).body.files, []);
  const sealed = new Blob([bytes(40)]);
  for (const [m, p, body] of [["GET", ""], ["DELETE", ""], ["PATCH", "", { meta: f.meta }], ["GET", "/chunks/0"], ["PUT", "/chunks/1", sealed], ["POST", "/complete", { meta: f.meta, size: 10, chunk_count: 1 }]]) {
    assert.equal((await bob.call(m, `/api/files/${f.id}${p}`, body)).status, 404, m + p);
  }
  const { key_wrapped } = await c.createFileKey(bob.key, f.id);
  assert.equal((await bob.call("POST", "/api/files", { id: f.id, key_wrapped, meta: f.meta, chunk_size: CS })).status, 409);
});

test("Telegram failures are never reported as success", async () => {
  const f = await newFile(alice);
  app.mock.faults.push({ on: "sendDocument", kind: "429" });
  const limited = await f.put(0, bytes(10));
  assert.equal(limited.status, 429);
  assert.equal(limited.body.retry_after, 1);
  app.mock.faults.push({ on: "sendDocument", kind: "500" });
  assert.equal((await f.put(0, bytes(10))).status, 502);
  app.mock.faults.push({ on: "sendDocument", kind: "lost" });
  const lost = await f.put(0, bytes(10));
  assert.equal(lost.status, 502);
  assert.ok(!JSON.stringify(lost.body).includes("bottest"));
  assert.deepEqual((await alice.call("GET", `/api/files/${f.id}`)).body.received, []);
  assert.equal((await alice.call("PUT", `/api/files/${f.id}/chunks/0`, new Blob([new Uint8Array(CS + 29)]))).status, 400);
});

test("a repeated chunk keeps one copy; delete removes chunks from Telegram", async () => {
  const f = await newFile(alice);
  const mine = () => [...app.mock.names].filter(([, n]) => n.startsWith(f.id)).map(([id]) => id);
  const data = bytes(100);
  await f.put(0, data);
  assert.equal((await f.put(0, data)).status, 200);
  assert.equal(mine().length, 2);
  await app.cron("17 * * * *");
  assert.equal(mine().length, 1); // surplus copy gone
  const got = await alice.call("GET", `/api/files/${f.id}/chunks/0`);
  assert.deepEqual(await c.openChunk(f.key, f.id, 0, got.body), data);

  assert.equal((await alice.call("DELETE", `/api/files/${f.id}`)).status, 200);
  assert.equal((await alice.call("GET", `/api/files/${f.id}`)).status, 404);
  for (let i = 0; mine().length && i < 20; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(mine().length, 0);
});

test("share links open one file or text, without an account, until removed", async () => {
  const f = await newFile(alice);
  const data = bytes(500);
  await f.put(0, data);
  const { body: { files } } = await alice.call("GET", "/api/files");
  const { key_wrapped } = files.find((x) => x.id === f.id);
  const share = async (user, file_id, seal, days = 7) => {
    const s = await c.newShare();
    const owner_info = await c.sealShareInfo(user.key, s.token, { secret: s.secret, label: "x" });
    const res = await user.call("POST", "/api/shares", { token: s.token, file_id, sealed: await seal(s.key), owner_info, days });
    return { ...s, res, headers: { "x-share-token": s.token } };
  };
  const fileKey = (key) => c.shareFileKey(alice.key, key, f.id, key_wrapped);
  assert.equal((await share(alice, f.id, fileKey)).res.status, 404); // still uploading
  await finish(alice, f, 500, 1);
  assert.equal((await share(bob, f.id, fileKey)).res.status, 404); // not Bob's
  assert.equal((await share(alice, f.id, fileKey, 31)).res.status, 400);
  const link = await share(alice, f.id, fileKey);
  assert.equal(link.res.status, 201);

  const anon = client();
  const got = await anon("GET", "/api/share", undefined, link.headers);
  assert.equal(got.status, 200);
  const key = await c.openSharedFileKey(link.key, f.id, got.body.sealed);
  assert.deepEqual(await c.openMeta(key, f.id, got.body.meta), { name: "x" });
  const chunk = await anon("GET", "/api/share/chunks/0", undefined, link.headers);
  assert.deepEqual(await c.openChunk(key, f.id, 0, chunk.body), data);
  assert.equal((await anon("GET", "/api/share/chunks/1", undefined, link.headers)).status, 404);
  // The link gives access to nothing else.
  assert.equal((await anon("GET", `/api/files/${f.id}`, undefined, link.headers)).status, 401);
  assert.equal((await anon("GET", "/api/share")).status, 404);
  assert.equal((await anon("GET", "/api/share", undefined, { "x-share-token": "A".repeat(43) })).status, 404);

  const text = "\ufeffxin chào 👋\n" + "é".repeat(99_000);
  const note = await share(alice, "", (k) => c.sealSharedText(k, text));
  assert.equal(note.res.status, 201);
  assert.equal(await c.openSharedText(note.key, (await anon("GET", "/api/share", undefined, note.headers)).body.sealed), text);
  assert.equal((await anon("GET", "/api/share/chunks/0", undefined, note.headers)).status, 404);

  const { body: { shares } } = await alice.call("GET", "/api/shares");
  assert.equal(shares.length, 2);
  for (const s of shares) assert.ok([link.secret, note.secret].includes((await c.openShareInfo(alice.key, s.id, s.owner_info)).secret));
  assert.ok(!JSON.stringify(shares).includes(link.secret));
  assert.deepEqual((await bob.call("GET", "/api/shares")).body.shares, []);
  assert.equal((await bob.call("DELETE", `/api/shares/${note.res.body.id}`)).status, 404);
  assert.equal((await alice.call("DELETE", `/api/shares/${note.res.body.id}`)).status, 200);
  assert.equal((await anon("GET", "/api/share", undefined, note.headers)).status, 404);

  app.d1(["execute", "DB", "--command", `UPDATE shares SET expires_at = 1 WHERE id = '${link.res.body.id}'`]);
  assert.equal((await anon("GET", "/api/share", undefined, link.headers)).status, 404);
  assert.equal((await anon("GET", "/api/share/chunks/0", undefined, link.headers)).status, 404);
  const last = await share(alice, f.id, fileKey);
  assert.equal((await alice.call("DELETE", `/api/files/${f.id}`)).status, 200); // takes its links along
  assert.equal((await anon("GET", "/api/share", undefined, last.headers)).status, 404);
});

test("password change and recovery keep the files readable and end old sessions", async () => {
  const old = await login("bob", "battery staple");
  const f = await newFile(bob);
  await f.put(0, bytes(5));
  const change = { current_auth: old.auth, ...(await c.passwordCredentials("second password", bob.master)) };
  assert.equal((await bob.call("POST", "/api/auth/password", { ...change, current_auth: alice.body.auth })).status, 403);
  assert.equal((await bob.call("POST", "/api/auth/password", change)).status, 200);
  assert.equal((await bob.call("GET", "/api/me")).status, 200);
  assert.equal((await old.call("GET", "/api/me")).status, 401);
  assert.equal((await login("bob", "battery staple")).res.status, 401);

  const call = client();
  const { auth: recovery_auth, wrapKey } = await c.deriveRecovery(bob.recoveryKey.toLowerCase());
  const { body } = await call("POST", "/api/auth/recover", { username: "bob", recovery_auth });
  const master = await c.unwrapMaster(wrapKey, body.master_recovery, "recovery");
  assert.deepEqual(master, bob.master);
  assert.equal((await call("POST", "/api/auth/recover/finish", { username: "bob", recovery_auth, ...(await c.passwordCredentials("third password", master)) })).status, 200);
  assert.equal((await login("bob", "third password")).res.status, 200);
});

test("guessing is throttled", async () => {
  const call = client();
  let status;
  for (let i = 0; i < 25 && status !== 429; i++) {
    status = (await call("POST", "/api/auth/login", { username: "alice", auth: "A".repeat(43) })).status;
  }
  assert.equal(status, 429);
});

// Last: it blocks this process for seconds, long enough for kept-alive
// connections to go stale.
test("the daily backup restores into an empty database", async () => {
  assert.equal((await app.cron("43 19 * * *")).status, 200);
  const id = [...app.mock.names].find(([, n]) => n.startsWith("storage-backup-"))?.[0];
  assert.ok(id, app.log());
  const file = join(app.dir, "backup.bin");
  writeFileSync(file, app.mock.read(id));
  const sql = execFileSync("node", ["scripts/restore.mjs", file], { cwd: new URL("..", import.meta.url), env: { ...process.env, BACKUP_KEY: app.BACKUP_KEY }, encoding: "utf8" });
  writeFileSync(join(app.dir, "restore.sql"), sql);
  const other = join(app.dir, "restored");
  app.d1(["migrations", "apply", "DB"], other);
  app.d1(["execute", "DB", "--file", join(app.dir, "restore.sql")], other);
  const dump = (state) => JSON.parse(app.d1(["execute", "DB", "--json", "--command", "SELECT * FROM users ORDER BY id; SELECT * FROM files ORDER BY id; SELECT * FROM chunks ORDER BY file_id, idx"], state)).map((r) => r.results);
  const restored = dump(other);
  assert.ok(restored.every((rows) => rows.length));
  assert.deepEqual(restored, dump(undefined));
});
