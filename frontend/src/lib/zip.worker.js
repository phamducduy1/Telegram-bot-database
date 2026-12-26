// Zips a folder as a stream, off the main thread. Produces one chunk per
// "next" message, so only the chunk being filled is ever in memory. Files are
// stored uncompressed: fast, light, and most large files don't compress.
import { makeZip } from "client-zip";

let reader;
let leftover = new Uint8Array();
let chunkSize;

async function nextChunk() {
    const out = new Uint8Array(chunkSize);
    let at = 0;
    while (at < chunkSize) {
        if (!leftover.length) {
            const { done, value } = await reader.read();
            if (done) break;
            leftover = value;
        }
        const part = leftover.subarray(0, chunkSize - at);
        out.set(part, at);
        at += part.length;
        leftover = leftover.subarray(part.length);
    }
    return at === chunkSize ? out : out.slice(0, at);
}

self.onmessage = async ({ data }) => {
    try {
        if (data.entries) {
            chunkSize = data.chunkSize;
            reader = makeZip(
                data.entries.map(({ path, file }) =>
                    file
                        ? {
                              name: path,
                              input: file,
                              lastModified: new Date(file.lastModified),
                          }
                        : { name: path }
                )
            ).getReader();
        }
        const chunk = await nextChunk();
        self.postMessage({ chunk }, [chunk.buffer]);
    } catch (err) {
        self.postMessage({ error: err.message || String(err) });
    }
};
