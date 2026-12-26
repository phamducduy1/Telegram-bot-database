// Turns chunks sent by the page into a normal browser download, for browsers
// that can't write to disk directly. Handles /__download/ only; caches nothing.
const downloads = new Map();

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("message", ({ data }) => {
    if (!data?.port) return; // keep-alive ping
    downloads.set(data.id, data);
    data.port.postMessage("registered");
});

self.addEventListener("fetch", (event) => {
    const { pathname } = new URL(event.request.url);
    if (!pathname.startsWith("/__download/")) return;
    const id = pathname.split("/").pop();
    const download = downloads.get(id);
    downloads.delete(id);
    if (!download) {
        event.respondWith(new Response("Download expired", { status: 410 }));
        return;
    }
    const { port, name, size } = download;
    let settle;
    const stream = new ReadableStream(
        {
            start(controller) {
                port.onmessage = ({ data }) => {
                    if (data.data) controller.enqueue(data.data);
                    else if (data.done) controller.close();
                    else controller.error(new Error("Download failed"));
                    settle?.();
                };
            },
            pull: () =>
                new Promise((resolve) => {
                    settle = resolve;
                    port.postMessage("pull");
                }),
            cancel: () => port.postMessage("cancel"),
        },
        { highWaterMark: 0 }
    );
    const encoded = encodeURIComponent(name).replace(
        /['()*]/g,
        (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
    );
    event.respondWith(
        new Response(stream, {
            headers: {
                "content-type": "application/octet-stream",
                // Otherwise Safari guesses a type and changes the file's extension.
                "x-content-type-options": "nosniff",
                "content-length": String(size),
                "content-disposition": `attachment; filename*=UTF-8''${encoded}`,
            },
        })
    );
});
