import { predictLength } from "client-zip";

// Folder sources look like { name, entries: [{ path, file? }] }.
// Entries without a file are empty folders.

const readBatch = (reader) =>
    new Promise((resolve, reject) => reader.readEntries(resolve, reject));

async function walk(entry, prefix, out) {
    const path = prefix + entry.name;
    if (entry.isFile) {
        const file = await new Promise((ok, no) => entry.file(ok, no));
        out.push({ path, file });
        return;
    }
    const reader = entry.createReader();
    let empty = true;
    // Browsers return at most 100 entries per call, so read until none remain.
    for (;;) {
        const batch = await readBatch(reader);
        if (!batch.length) break;
        empty = false;
        for (const child of batch) await walk(child, `${path}/`, out);
    }
    if (empty) out.push({ path: `${path}/` });
}

// Must be called directly in the drop handler: the browser clears the dropped
// items as soon as the handler yields.
export function readDrop(dataTransfer) {
    const items = [...dataTransfer.items].filter((i) => i.kind === "file");
    const dropped = items.map((item) => ({
        entry: item.webkitGetAsEntry?.(),
        file: item.getAsFile(),
    }));
    return Promise.all(
        dropped.map(async ({ entry, file }) => {
            if (!entry?.isDirectory) return { file };
            const entries = [];
            await walk(entry, "", entries);
            return { folder: { name: entry.name, entries } };
        })
    );
}

export function readFolderInput(files) {
    const folders = Map.groupBy(
        files,
        (f) => f.webkitRelativePath.split("/")[0] || "folder"
    );
    return [...folders].map(([name, list]) => ({
        folder: {
            name,
            entries: list.map((file) => ({
                path: file.webkitRelativePath || file.name,
                file,
            })),
        },
    }));
}

export const zipSize = (entries) =>
    Number(
        predictLength(
            entries.map(({ path, file }) =>
                file ? { name: path, size: file.size } : { name: path }
            )
        )
    );

// Yields [index, Uint8Array]. Asks for the next chunk only when consumed.
export async function* zipChunks(entries, chunkSize) {
    const worker = new Worker(new URL("./zip.worker.js", import.meta.url), {
        type: "module",
    });
    try {
        for (let index = 0; ; index++) {
            const chunk = await new Promise((resolve, reject) => {
                worker.onmessage = ({ data }) =>
                    data.error
                        ? reject(new Error(`Can't zip folder: ${data.error}`))
                        : resolve(data.chunk);
                worker.onerror = () =>
                    reject(new Error("The zip worker crashed"));
                worker.postMessage(index ? {} : { entries, chunkSize });
            });
            if (chunk.length) yield [index, chunk];
            if (chunk.length < chunkSize) return;
        }
    } finally {
        worker.terminate();
    }
}
