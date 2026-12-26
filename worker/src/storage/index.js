// A storage backend is an object with:
//   put(env, body, length, name) -> ref        store a stream, return JSON-able ref
//   get(env, ref)                -> Response   stream it back
//   remove(env, refs)            -> boolean[]  delete each ref; true = gone
// To add a platform: implement those three, register it here, and change
// DEFAULT_BACKEND. Existing chunks keep the backend they were stored with.
import * as telegram from "./telegram.js";

const backends = { telegram };

export const DEFAULT_BACKEND = "telegram";
export const backend = (name) => backends[name];
