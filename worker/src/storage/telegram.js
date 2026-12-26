import { HttpError } from "../http.js";

const base = (env) => env.TELEGRAM_API || "https://api.telegram.org";
const method = (env, name) => `${base(env)}/bot${env.TELEGRAM_BOT_TOKEN}/${name}`;

async function call(url, init) {
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    // The original error may contain the URL, and with it the bot token.
    throw new HttpError(502, "Could not reach Telegram");
  }
  const body = await res.json().catch(() => ({}));
  if (body.ok) return body.result;
  if (body.error_code === 429) {
    throw new HttpError(429, "Telegram rate limit", {
      retry_after: body.parameters?.retry_after ?? 5,
    });
  }
  throw new HttpError(502, `Telegram: ${body.description || `HTTP ${res.status}`}`);
}

export async function put(env, body, length, name) {
  // Wrap the stream in multipart framing. The runtime copies the bytes
  // natively, so this costs almost no CPU however large the chunk is.
  const boundary = crypto.randomUUID();
  const enc = new TextEncoder();
  const head = enc.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="${name}"\r\n` +
      "Content-Type: application/octet-stream\r\n\r\n",
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const { readable, writable } = new FixedLengthStream(head.length + length + tail.length);

  const pump = async () => {
    let writer = writable.getWriter();
    await writer.write(head);
    writer.releaseLock();
    await body.pipeTo(writable, { preventClose: true });
    writer = writable.getWriter();
    await writer.write(tail);
    await writer.close();
  };
  // A broken source aborts the stream, which fails the request below.
  pump().catch(() => {});

  const query = new URLSearchParams({
    chat_id: env.TELEGRAM_CHAT_ID,
    disable_notification: "true",
    disable_content_type_detection: "true",
  });
  const message = await call(`${method(env, "sendDocument")}?${query}`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: readable,
  });

  const ref = {
    chat_id: message.chat?.id ?? env.TELEGRAM_CHAT_ID,
    message_id: message.message_id,
    file_id: message.document?.file_id,
  };
  if (!ref.file_id || message.document.file_size !== length) {
    await remove(env, [ref]).catch(() => {});
    throw new HttpError(502, "Telegram stored the chunk incorrectly");
  }
  return ref;
}

export async function get(env, ref) {
  const file = await call(`${method(env, "getFile")}?${new URLSearchParams({ file_id: ref.file_id })}`);
  let res;
  try {
    res = await fetch(`${base(env)}/file/bot${env.TELEGRAM_BOT_TOKEN}/${file.file_path}`);
  } catch {
    throw new HttpError(502, "Could not reach Telegram");
  }
  if (!res.ok) throw new HttpError(502, `Telegram file server: HTTP ${res.status}`);
  return res;
}

// Up to 100 refs. Tries one bulk call first, since free Workers can only make
// 50 outside calls per run.
export async function remove(env, refs) {
  const chats = Map.groupBy(refs.keys(), (i) => String(refs[i].chat_id));
  const done = refs.map(() => false);
  let singles = 20;
  const post = (name, data) =>
    call(method(env, name), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });

  for (const [chat_id, indexes] of chats) {
    try {
      await post("deleteMessages", { chat_id, message_ids: indexes.map((i) => refs[i].message_id) });
      for (const i of indexes) done[i] = true;
      continue;
    } catch (err) {
      if (err.status === 429) return done;
    }
    for (const i of indexes) {
      if (singles-- <= 0) return done;
      try {
        await post("deleteMessage", { chat_id, message_id: refs[i].message_id });
        done[i] = true;
      } catch (err) {
        if (err.status === 429) return done;
        done[i] = /message to delete not found/i.test(err.message);
      }
    }
  }
  return done;
}
