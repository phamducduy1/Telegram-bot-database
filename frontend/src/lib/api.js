const STALL_MS = 120_000;

export class ApiError extends Error {
    constructor(status, message, retryAfter) {
        super(message);
        this.status = status; // 0 = network problem
        this.retryAfter = retryAfter;
    }
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn);

function toError(status, body, path) {
    if (status === 401 && !path.startsWith("/api/auth/")) onUnauthorized();
    return new ApiError(
        status,
        body?.error || `Server error (${status})`,
        body?.retry_after
    );
}

export async function api(method, path, body, signal, headers) {
    let res;
    try {
        res = await fetch(path, {
            method,
            signal,
            headers: body ? { "content-type": "application/json", ...headers } : headers,
            body: body && JSON.stringify(body),
        });
    } catch (err) {
        if (signal?.aborted) throw err;
        throw new ApiError(0, "Can't reach the server");
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw toError(res.status, data, path);
    return data;
}

// XMLHttpRequest because fetch can't report upload progress.
export function putChunk(path, blob, { signal, onProgress }) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        let stall;
        const alive = () => {
            clearTimeout(stall);
            stall = setTimeout(() => xhr.abort(), STALL_MS);
        };
        const cancel = () => xhr.abort();
        const settle = (fn, value) => {
            clearTimeout(stall);
            signal.removeEventListener("abort", cancel);
            fn(value);
        };
        xhr.open("PUT", path);
        xhr.responseType = "json";
        xhr.upload.onprogress = (e) => {
            alive();
            onProgress(e.loaded);
        };
        xhr.onload = () =>
            xhr.status >= 200 && xhr.status < 300
                ? settle(resolve)
                : settle(reject, toError(xhr.status, xhr.response, path));
        xhr.onerror = () =>
            settle(reject, new ApiError(0, "Connection lost during upload"));
        xhr.onabort = () =>
            settle(
                reject,
                signal.aborted
                    ? signal.reason
                    : new ApiError(0, "The upload stalled")
            );
        if (signal.aborted) return reject(signal.reason);
        signal.addEventListener("abort", cancel);
        alive();
        xhr.send(blob);
    });
}

export async function getChunk(path, length, { signal, onProgress, headers }) {
    const stalled = new AbortController();
    let stall;
    const alive = () => {
        clearTimeout(stall);
        stall = setTimeout(() => stalled.abort(), STALL_MS);
    };
    alive();
    try {
        const res = await fetch(path, {
            headers,
            signal: AbortSignal.any([signal, stalled.signal]),
        });
        if (!res.ok) {
            throw toError(res.status, await res.json().catch(() => null), path);
        }
        const out = new Uint8Array(length);
        const reader = res.body.getReader();
        let at = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (at + value.length > length) {
                throw new ApiError(0, "The server sent too much data");
            }
            out.set(value, at);
            at += value.length;
            alive();
            onProgress(at);
        }
        if (at !== length) throw new ApiError(0, "The download was cut short");
        return out;
    } catch (err) {
        if (signal.aborted) throw signal.reason;
        if (err instanceof ApiError) throw err;
        throw new ApiError(0, "Connection lost during download");
    } finally {
        clearTimeout(stall);
    }
}
