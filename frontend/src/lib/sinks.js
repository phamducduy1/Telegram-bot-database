// Where a download goes. Each sink has write(index, position, data, signal), close()
// and abort(). None of them ever leaves a partial file that looks complete.

const SMALL = 40 * 1024 * 1024;

export async function openSink(name, size, signal, onCancel) {
    if (size <= SMALL) return blobSink(name);
    if (window.showSaveFilePicker) {
        // Must run right after the click, before anything slow.
        const handle = await window.showSaveFilePicker({ suggestedName: name });
        return diskSink(await handle.createWritable());
    }
    return streamSink(name, size, signal, onCancel);
}

function blobSink(name) {
    const parts = [];
    return {
        write: async (index, _position, data) => void (parts[index] = data),
        close: async () => {
            const url = URL.createObjectURL(new Blob(parts));
            const a = document.createElement("a");
            a.href = url;
            a.download = name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
        },
        abort: async () => void (parts.length = 0),
    };
}

// Chrome and Edge. Writes to a temporary file that only replaces the target
// on close(), so order doesn't matter and failures leave nothing behind.
const diskSink = (writable) => ({
    write: (_index, position, data) =>
        writable.write({ type: "write", position, data }),
    close: () => writable.close(),
    abort: () => writable.abort().catch(() => {}),
});

async function activeWorker(registration) {
    const worker =
        registration.active ?? registration.waiting ?? registration.installing;
    while (worker.state !== "activated") {
        if (worker.state === "redundant") {
            throw new Error("The browser couldn't prepare the download. Try again.");
        }
        await new Promise((resolve) =>
            worker.addEventListener("statechange", resolve, { once: true })
        );
    }
    return worker;
}

// Firefox and Safari. A service worker answers a normal browser download, and
// asks this page for the next chunk whenever the browser is ready for more.
async function streamSink(name, size, signal, onCancel) {
    if (!navigator.serviceWorker) {
        throw new Error(
            "This browser window can't save large files. Private windows often block this; try a normal one."
        );
    }
    // The narrow scope keeps it away from every other request.
    const active = await activeWorker(
        await navigator.serviceWorker.register("/sw.js", { scope: "/__download/" })
    );
    signal.throwIfAborted();
    const id = crypto.randomUUID();
    const { port1, port2 } = new MessageChannel();
    const ready = new Map(); // index -> { data, resolve }
    let next = 0;
    let wanted = 0;
    let started = false;

    const flush = () => {
        while (wanted > 0 && ready.has(next)) {
            const { data, resolve } = ready.get(next);
            ready.delete(next++);
            wanted--;
            port1.postMessage({ data }, [data.buffer]);
            resolve();
        }
    };
    const iframe = document.createElement("iframe");
    iframe.hidden = true;
    // Browsers stop service workers that look idle.
    const ping = setInterval(() => active.postMessage("ping"), 10_000);
    const cleanup = () => {
        clearInterval(ping);
        setTimeout(() => {
            iframe.remove();
            port1.close();
        }, 30_000);
    };

    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            cleanup();
            reject(new Error("The browser didn't start the download"));
        }, 15_000);
        port1.onmessage = ({ data }) => {
            if (data === "registered") {
                iframe.src = `/__download/${id}`;
                document.body.append(iframe);
            } else if (data === "pull") {
                wanted++;
                if (!started) {
                    started = true;
                    clearTimeout(timer);
                    resolve();
                }
                flush();
            } else if (data === "cancel") onCancel();
        };
        active.postMessage({ id, name, size, port: port2 }, [port2]);
    });

    return {
        // Resolves once the browser has taken the chunk, which is what keeps
        // later chunks from piling up in memory.
        write: (index, _position, data, inner) =>
            new Promise((resolve, reject) => {
                inner.throwIfAborted();
                inner.addEventListener("abort", () => reject(inner.reason), {
                    once: true,
                });
                ready.set(index, { data, resolve });
                flush();
            }),
        close: async () => {
            port1.postMessage({ done: true });
            cleanup();
        },
        abort: async () => {
            port1.postMessage({ failed: true });
            cleanup();
        },
    };
}
