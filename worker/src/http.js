export class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "cache-control": "no-store", ...headers } });

export const now = () => Math.floor(Date.now() / 1000);

export async function sha256(text) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return new Uint8Array(hash).toHex();
}

const MAX_JSON = 16 * 1024;

// Reads a small JSON body and checks each field against `shape`, which maps a
// name to a RegExp (strings) or a [min, max] pair (integers).
export async function readJson(request, shape, limit = MAX_JSON) {
  if (Number(request.headers.get("content-length") ?? Infinity) > limit) {
    throw new HttpError(413, "Request too large");
  }
  const body = await request.json().catch(() => null);
  const out = {};
  for (const [name, rule] of Object.entries(shape)) {
    const value = body?.[name];
    const ok = Array.isArray(rule)
      ? Number.isSafeInteger(value) && value >= rule[0] && value <= rule[1]
      : typeof value === "string" && rule.test(value);
    if (!ok) throw new HttpError(400, `Invalid ${name}`);
    out[name] = value;
  }
  return out;
}
