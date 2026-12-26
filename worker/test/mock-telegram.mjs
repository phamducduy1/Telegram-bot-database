// Stand-in for the Bot API. Documents are kept on disk so multi-GB tests don't
// need multi-GB memory. `faults` makes upcoming calls misbehave.
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";

export async function startMock(dir) {
  mkdirSync(dir, { recursive: true });
  let nextId = 0;
  const names = new Map();
  const mock = {
    faults: [], // { on: "sendDocument" | "getFile" | "file", kind: "429"|"500"|"corrupt"|"lost" }
    calls: [],
    names,
    stored: () => readdirSync(dir).map(Number).sort((a, b) => a - b),
    read: (id) => readFileSync(join(dir, String(id))),
  };
  const fault = (on) => {
    const i = mock.faults.findIndex((f) => f.on === on);
    return i < 0 ? null : mock.faults.splice(i, 1)[0].kind;
  };
  const has = (id) => /^\d+$/.test(id) && names.has(Number(id));

  const server = http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://x");
    const parts = [];
    for await (const p of req) parts.push(p);
    const body = Buffer.concat(parts);
    const send = (o, s = o.ok ? 200 : o.error_code) =>
      res.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(o));
    const isFile = pathname.startsWith("/file/");
    const name = isFile ? "file" : pathname.split("/").pop();
    mock.calls.push(name);
    const kind = fault(name);
    if (kind === "429") return send({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 1 } });
    if (kind === "500") return send({ ok: false, error_code: 500, description: "Internal Server Error" });

    if (name === "sendDocument") {
      const start = body.indexOf("\r\n\r\n") + 4;
      const boundary = req.headers["content-type"].split("boundary=")[1];
      const end = body.length - `\r\n--${boundary}--\r\n`.length;
      if (!searchParams.get("chat_id") || body.length !== Number(req.headers["content-length"])) {
        return send({ ok: false, error_code: 400, description: "Bad Request" });
      }
      const id = ++nextId;
      writeFileSync(join(dir, String(id)), body.subarray(start, end));
      names.set(id, body.subarray(0, start).toString().match(/filename="([^"]*)"/)[1]);
      if (kind === "lost") return req.socket.destroy(); // stored, but the reply never arrives
      return send({ ok: true, result: { message_id: id, chat: { id: -100 }, document: { file_id: String(id), file_size: end - start } } });
    }
    if (name === "getFile") {
      const id = searchParams.get("file_id");
      return has(id)
        ? send({ ok: true, result: { file_path: `documents/${id}` } })
        : send({ ok: false, error_code: 400, description: "Bad Request: invalid file_id" });
    }
    if (name === "deleteMessages") {
      for (const id of JSON.parse(body).message_ids) {
        rmSync(join(dir, String(id)), { force: true });
        names.delete(id);
      }
      return send({ ok: true, result: true });
    }
    if (isFile) {
      const id = pathname.split("/").pop();
      if (!has(id)) return res.writeHead(404).end();
      const data = readFileSync(join(dir, id));
      if (kind === "corrupt") data[Math.floor(data.length / 2)] ^= 1;
      return res.writeHead(200, { "content-length": statSync(join(dir, id)).size }).end(data);
    }
    send({ ok: false, error_code: 404, description: "Not Found" });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  mock.url = `http://127.0.0.1:${server.address().port}`;
  mock.stop = () => {
    server.closeAllConnections();
    server.close();
  };
  return mock;
}
