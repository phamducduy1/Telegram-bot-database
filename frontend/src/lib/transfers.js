import { api, getChunk, putChunk } from "./api";
import * as c from "./crypto";
import { isPhone, keepAwake } from "./device";
import { Slots, runChunks, withRetry } from "./flow";
import { zipChunks, zipSize } from "./folders";
import { openSink } from "./sinks";

// Memory use is bounded by these: each slot holds one chunk, before and after
// encryption, across all transfers. (Folder zips prepare one more ahead.)
const uploadSlots = new Slots(isPhone ? 2 : 3);
const downloadSlots = new Slots(isPhone ? 2 : 3);
const fileSlots = new Slots(3);

// --- State shown in the interface ------------------------------------------

let items = [];
let snapshot = items;
let timer;
const listeners = new Set();

function changed() {
    timer ??= setTimeout(() => {
        timer = undefined;
        snapshot = items.map((i) => ({ ...i }));
        keepAwake(isBusy());
        listeners.forEach((fn) => fn());
    }, 150);
}

export const subscribe = (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};
export const getTransfers = () => snapshot;
export const isBusy = () =>
    items.some((i) => i.state === "active" || i.state === "queued");

function update(item, values) {
    Object.assign(item, values);
    changed();
}

// Runs one transfer and records how it ended.
async function run(item, job) {
    const controller = new AbortController();
    update(item, { state: "queued", loaded: 0, note: "", error: "", controller });
    if (!items.includes(item)) items = [...items, item];
    changed();
    try {
        await job(controller.signal);
        update(item, { state: "done", loaded: item.total, note: "" });
    } catch (err) {
        const cancelled = controller.signal.aborted || err.name === "AbortError";
        update(item, {
            state: cancelled ? "cancelled" : "error",
            error: cancelled ? "" : err.message || String(err),
            note: "",
        });
        if (!cancelled) console.error(err);
    }
}

const find = (id) => items.find((i) => i.id === id);
export const cancel = (id) => find(id)?.controller.abort();
export const retry = (id) => find(id)?.start();
export function dismiss(id) {
    items = items.filter((i) => i.id !== id);
    changed();
}
export function reset() {
    items.forEach((i) => i.controller.abort());
    items = [];
    changed();
}

// Adds up progress reported separately by each chunk.
function progress(item, start = 0) {
    const parts = new Map();
    let base = start;
    return {
        set(index, bytes) {
            parts.set(index, bytes);
            let sum = base;
            for (const n of parts.values()) sum += n;
            update(item, { loaded: Math.min(sum, item.total) });
        },
        finish(index, bytes) {
            parts.delete(index);
            base += bytes;
        },
    };
}

// --- Uploads ---------------------------------------------------------------

const chunkCount = (size) => Math.ceil(size / c.CHUNK_SIZE);

// `source` is { file } or { folder }. `pending` lists unfinished uploads from
// earlier; choosing the same file again continues one of them.
export function upload(source, session, pending, onChange) {
    const { file, folder } = source;
    const item = {
        id: crypto.randomUUID(),
        kind: "upload",
        name: file ? file.name : `${folder.name}.zip`,
        total: file ? file.size : zipSize(folder.entries),
    };
    const claimed = new Set(
        items
            .filter((i) => i.state === "active" || i.state === "queued")
            .map((i) => i.fileId)
    );
    const previous =
        file &&
        pending.find(
            (p) =>
                !claimed.has(p.id) &&
                p.meta?.name === file.name &&
                p.meta.size === file.size &&
                p.meta.modified === file.lastModified
        );
    item.fileId = previous?.id;
    item.fileKey = previous?.key;

    item.start = () =>
        run(item, async (signal) => {
            const releaseFile = await fileSlots.acquire(signal);
            try {
                update(item, { state: "active" });
                await (file
                    ? uploadFile(item, file, session, signal)
                    : uploadFolder(item, folder, session, signal));
            } finally {
                releaseFile();
                onChange();
            }
        });
    item.start();
}

const retryOptions = (item, signal, lane = "upload") => ({
    signal,
    lane,
    onWait: (note) => note !== item.note && update(item, { note }),
});

async function createFile(item, session, meta, signal) {
    const id = crypto.randomUUID();
    const { key, key_wrapped } = await c.createFileKey(session.masterKey, id);
    const body = {
        id,
        key_wrapped,
        meta: await c.sealMeta(key, id, meta),
        chunk_size: c.CHUNK_SIZE,
    };
    await withRetry(() => api("POST", "/api/files", body, signal), retryOptions(item, signal));
    item.fileId = id;
    item.fileKey = key;
}

// Takes a function so that the unencrypted copy can be freed before sending.
async function sendChunk(item, index, read, track, signal) {
    const seal = async () => {
        const data = await read();
        return [data.byteLength, await c.sealChunk(item.fileKey, item.fileId, index, data)];
    };
    const [length, sealed] = await seal();
    await withRetry(
        () =>
            putChunk(`/api/files/${item.fileId}/chunks/${index}`, sealed, {
                signal,
                onProgress: (n) => track.set(index, Math.min(n, length)),
            }),
        retryOptions(item, signal)
    );
    track.finish(index, length);
}

async function finishFile(item, meta, signal) {
    // The chunk count is sealed in the metadata so that a shortened file can
    // be detected when downloading.
    const chunks = chunkCount(meta.size);
    const body = {
        meta: await c.sealMeta(item.fileKey, item.fileId, { ...meta, chunks }),
        size: meta.size,
        chunk_count: chunks,
    };
    await withRetry(
        () => api("POST", `/api/files/${item.fileId}/complete`, body, signal),
        retryOptions(item, signal)
    );
}

async function uploadFile(item, file, session, signal) {
    const meta = {
        name: file.name,
        type: file.type,
        size: file.size,
        modified: file.lastModified,
    };
    let received = new Set();
    if (item.fileId) {
        try {
            const details = await withRetry(
                () => api("GET", `/api/files/${item.fileId}`, undefined, signal),
                retryOptions(item, signal)
            );
            received = new Set(details.received);
        } catch (err) {
            if (err.status !== 404) throw err;
            item.fileId = undefined; // deleted meanwhile: start over
        }
    }
    if (!item.fileId) await createFile(item, session, meta, signal);

    const slice = (i) =>
        file.slice(i * c.CHUNK_SIZE, Math.min((i + 1) * c.CHUNK_SIZE, file.size));
    const all = Array.from({ length: chunkCount(file.size) }, (_, i) => i);
    const track = progress(
        item,
        all.filter((i) => received.has(i)).reduce((sum, i) => sum + slice(i).size, 0)
    );
    await runChunks({
        indexes: all.filter((i) => !received.has(i)),
        slots: uploadSlots,
        signal,
        start: async (i, inner) => {
            const read = () =>
                slice(i)
                    .arrayBuffer()
                    .catch(() => {
                        throw new Error("The file was changed, moved or can't be read");
                    });
            await sendChunk(item, i, read, track, inner);
        },
    });
    await finishFile(item, meta, signal);
}

async function uploadFolder(item, folder, session, signal) {
    // A zip can't be continued midway, so a retry starts from scratch.
    if (item.fileId) {
        await api("DELETE", `/api/files/${item.fileId}`, undefined, signal).catch((err) => {
            if (err.status !== 404) throw err;
        });
    }
    const meta = {
        name: item.name,
        type: "application/zip",
        size: item.total,
        modified: Date.now(),
        folder: true,
    };
    await createFile(item, session, meta, signal);
    const track = progress(item);
    let size = 0;
    await runChunks({
        indexes: zipChunks(folder.entries, c.CHUNK_SIZE),
        slots: uploadSlots,
        signal,
        start: async ([i, data], inner) => {
            size += data.length;
            await sendChunk(item, i, () => data, track, inner);
        },
    });
    await finishFile(item, { ...meta, size }, signal);
}

// --- Downloads ---------------------------------------------------------------

// `file.chunks` says where to fetch from when it isn't the user's own file.
export function download(file) {
    const { name, size, chunks } = file.meta;
    const { path, headers } = file.chunks ?? { path: `/api/files/${file.id}/chunks` };
    const item = { id: crypto.randomUUID(), kind: "download", name, total: size, sourceId: file.id };
    item.start = () =>
        run(item, async (signal) => {
            // Use the sealed values, never the server's, to detect missing data.
            if (chunks !== Math.ceil(size / file.chunk_size)) {
                throw new Error("This file's details are damaged");
            }
            const sink = await openSink(name, size, signal, () => item.controller.abort());
            try {
                update(item, { state: "active" });
                const track = progress(item);
                await runChunks({
                    indexes: Array.from({ length: chunks }, (_, i) => i),
                    slots: downloadSlots,
                    signal,
                    start: async (i, inner) => {
                        const position = i * file.chunk_size;
                        const length = Math.min(file.chunk_size, size - position);
                        const data = await withRetry(async () => {
                            const sealed = await getChunk(
                                `${path}/${i}`,
                                length + c.CHUNK_OVERHEAD,
                                {
                                    signal: inner,
                                    headers,
                                    onProgress: (n) => track.set(i, Math.min(n, length)),
                                }
                            );
                            return c.openChunk(file.key, file.id, i, sealed).catch(() => {
                                // status 0: worth fetching again before giving up
                                const err = new Error(`Part ${i + 1} is damaged`);
                                err.status = 0;
                                throw err;
                            });
                        }, retryOptions(item, inner, "download"));
                        await sink.write(i, position, data, inner);
                        track.finish(i, length);
                    },
                });
                signal.throwIfAborted();
                await sink.close();
            } catch (err) {
                await sink.abort();
                throw err;
            }
        });
    item.start();
}

// --- File list ---------------------------------------------------------------

export async function listFiles(session) {
    const { files } = await api("GET", "/api/files");
    return Promise.all(
        files.map(async (file) => {
            try {
                const key = await c.openFileKey(session.masterKey, file.id, file.key_wrapped);
                return { ...file, key, meta: await c.openMeta(key, file.id, file.meta) };
            } catch {
                return { ...file, key: null, meta: null }; // shown as unreadable
            }
        })
    );
}

export async function rename(file, name) {
    const meta = await c.sealMeta(file.key, file.id, { ...file.meta, name });
    await api("PATCH", `/api/files/${file.id}`, { meta });
}

export const removeFile = (file) => api("DELETE", `/api/files/${file.id}`);
