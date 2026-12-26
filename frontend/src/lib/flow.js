// Concurrency limits and retries.

export const sleep = (ms, signal) =>
    new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });

// Waits until the device has a connection again.
const online = (signal) =>
    new Promise((resolve, reject) => {
        const done = () => {
            window.removeEventListener("online", done);
            signal?.removeEventListener("abort", done);
            if (signal?.aborted) reject(signal.reason);
            else resolve();
        };
        if (navigator.onLine || signal?.aborted) return done();
        window.addEventListener("online", done);
        signal?.addEventListener("abort", done);
    });

export class Slots {
    #free;
    #queue = [];
    constructor(count) {
        this.#free = count;
    }
    // Resolves to a release function that is safe to call twice.
    async acquire(signal) {
        signal?.throwIfAborted();
        if (this.#free > 0) this.#free--;
        else {
            await new Promise((resolve, reject) => {
                const entry = () => {
                    signal?.removeEventListener("abort", onAbort);
                    resolve();
                };
                const onAbort = () => {
                    this.#queue.splice(this.#queue.indexOf(entry), 1);
                    reject(signal.reason);
                };
                this.#queue.push(entry);
                signal?.addEventListener("abort", onAbort, { once: true });
            });
        }
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const next = this.#queue.shift();
            if (next) next();
            else this.#free++;
        };
    }
}

const MAX_TRIES = 6;
const pausedUntil = { upload: 0, download: 0 };

// Retries network and server errors with growing delays. A Telegram rate limit
// pauses every transfer in the same lane, and being offline waits for a
// connection. Neither uses up a try.
export async function withRetry(fn, { signal, lane, onWait = () => {} }) {
    for (let tries = 1; ; ) {
        const pause = pausedUntil[lane] - Date.now();
        if (pause > 0) {
            onWait(`Waiting ${Math.ceil(pause / 1000)}s for Telegram's rate limit`);
            await sleep(pause + Math.random() * 500, signal);
            continue;
        }
        onWait("");
        try {
            return await fn();
        } catch (err) {
            signal?.throwIfAborted();
            if (err.status === 429) {
                const wait = (err.retryAfter ?? 5) * 1000;
                pausedUntil[lane] = Math.max(pausedUntil[lane], Date.now() + wait);
                continue;
            }
            if (err.status === 0 && !navigator.onLine) {
                onWait("Waiting for a connection");
                await online(signal);
                continue;
            }
            const temporary = err.status === 0 || err.status >= 500;
            if (!temporary || tries >= MAX_TRIES) throw err;
            onWait(`${err.message}. Retrying (${tries}/${MAX_TRIES - 1})`);
            await sleep(
                Math.min(30_000, 1000 * 2 ** (tries - 1)) * (0.75 + Math.random() / 2),
                signal
            );
            tries++;
        }
    }
}

// Runs `start(i, signal)` for each index, each holding one slot. The
// first failure cancels the rest, and nothing is left running afterwards.
export async function runChunks({ indexes, slots, signal, start }) {
    const failed = new AbortController();
    const inner = AbortSignal.any([signal, failed.signal]);
    const running = new Set();
    let error;
    try {
        for await (const i of indexes) {
            const release = await slots.acquire(inner);
            const task = (async () => start(i, inner))()
                .catch((err) => {
                    error ??= err;
                    failed.abort(err);
                })
                .finally(() => {
                    release();
                    running.delete(task);
                });
            running.add(task);
        }
    } catch (err) {
        error ??= err;
        failed.abort(err);
    }
    await Promise.all(running);
    signal.throwIfAborted();
    if (error) throw error;
}
