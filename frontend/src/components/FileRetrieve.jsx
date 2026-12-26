import { useState } from "react";
import { Download, FileText, Folder, HardDrive, Pencil, RefreshCw, Share2, Trash2 } from "lucide-react";
import { shareFile } from "../lib/shares";
import { download, removeFile, rename } from "../lib/transfers";
import ShareForm from "./ShareForm";
import TransferList from "./TransferList";
import { Button, ErrorText, formatBytes } from "./ui";

const FileRow = ({ session, file, busy, onChange }) => {
    const [name, setName] = useState(null); // a string while renaming
    const [sharing, setSharing] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [error, setError] = useState("");
    const [working, setWorking] = useState(false);
    const { meta } = file;
    const unfinished = file.status === "uploading";
    const Icon = meta?.folder ? Folder : FileText;

    const act = async (fn) => {
        setError("");
        setWorking(true);
        try {
            await fn();
            setName(null);
            await onChange();
        } catch (err) {
            setError(err.message);
        } finally {
            setWorking(false);
        }
    };

    return (
        <li className="bg-gray-800 rounded p-3 space-y-2" data-testid={unfinished ? "unfinished" : "file"}>
            {name === null ? (
                <div className="flex items-center gap-2">
                    <Icon className="w-5 h-5 shrink-0 text-gray-400" />
                    <span className="truncate font-semibold" title={meta?.name}>
                        {meta?.name ?? "Unreadable file"}
                    </span>
                </div>
            ) : (
                <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (name.trim()) act(() => rename(file, name.trim()));
                    }}
                >
                    <input
                        autoFocus
                        aria-label="New name"
                        maxLength={255}
                        className="flex-1 min-w-0 rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm pointer-coarse:text-base pointer-coarse:py-2"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                    />
                    <Button type="submit" look="primary" disabled={working}>
                        Save
                    </Button>
                    <Button onClick={() => setName(null)}>Cancel</Button>
                </form>
            )}
            <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-gray-400 basis-full sm:basis-0 sm:flex-1">
                    {formatBytes(meta?.size ?? file.size)} · {new Date(file.created_at * 1000).toLocaleString()}
                    {unfinished && (
                        <span className="block text-yellow-300">
                            {meta && !meta.folder
                                ? "Unfinished. Choose the same file again to continue."
                                : "Unfinished. Discard it and upload again."}
                        </span>
                    )}
                </p>
                {confirming ? (
                    <>
                        <Button look="danger" disabled={working} onClick={() => act(() => removeFile(file))}>
                            {unfinished ? "Discard" : "Delete forever"}
                        </Button>
                        <Button onClick={() => setConfirming(false)}>Keep</Button>
                    </>
                ) : (
                    <>
                        {!unfinished && meta && (
                            <>
                                <Button look="primary" disabled={busy} onClick={() => download(file)}>
                                    <Download className="w-4 h-4" />
                                    Download
                                </Button>
                                <Button
                                    aria-label={`Share ${meta.name}`}
                                    aria-expanded={sharing}
                                    onClick={() => setSharing((v) => !v)}
                                >
                                    <Share2 className="w-4 h-4" />
                                </Button>
                                <Button aria-label={`Rename ${meta.name}`} onClick={() => setName(meta.name)}>
                                    <Pencil className="w-4 h-4" />
                                </Button>
                            </>
                        )}
                        <Button
                            aria-label={`Delete ${meta?.name ?? "file"}`}
                            disabled={busy}
                            onClick={() => setConfirming(true)}
                        >
                            <Trash2 className="w-4 h-4" />
                        </Button>
                    </>
                )}
            </div>
            {sharing && (
                <ShareForm
                    create={async (days) => {
                        const link = await shareFile(session, file, days);
                        onChange();
                        return link;
                    }}
                />
            )}
            <ErrorText>{error}</ErrorText>
        </li>
    );
};

const FileRetrieve = ({ session, files, error, transfers, onChange }) => {
    const [refreshing, setRefreshing] = useState(false);
    const downloads = transfers.filter((t) => t.kind === "download");
    const running = (t) => t.state === "active" || t.state === "queued";
    // Uploads in progress already have a row on the upload side.
    const uploading = new Set(transfers.filter((t) => t.kind === "upload" && running(t)).map((t) => t.fileId));
    const downloading = new Set(downloads.filter(running).map((t) => t.sourceId));
    const shown = files?.filter((f) => !uploading.has(f.id));

    return (
        <section className="space-y-4">
            <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold flex items-center gap-2">
                    <HardDrive className="w-5 h-5 text-blue-300" />
                    Your files
                </h2>
                <Button
                    disabled={refreshing}
                    onClick={async () => {
                        setRefreshing(true);
                        await onChange();
                        setRefreshing(false);
                    }}
                >
                    <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
                    Refresh
                </Button>
            </div>
            <ErrorText>{error}</ErrorText>
            <TransferList transfers={downloads} />
            {shown?.length ? (
                <ul className="space-y-2">
                    {shown.map((file) => (
                        <FileRow
                            key={file.id}
                            session={session}
                            file={file}
                            busy={downloading.has(file.id)}
                            onChange={onChange}
                        />
                    ))}
                </ul>
            ) : (
                <p className="text-gray-400 text-center py-8">{shown ? "No files yet" : error ? "" : "Loading…"}</p>
            )}
        </section>
    );
};

export default FileRetrieve;
