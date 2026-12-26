import { useEffect, useState, useSyncExternalStore } from "react";
import { Download, FileText } from "lucide-react";
import { openShare } from "../lib/shares";
import { download, getTransfers, isBusy, subscribe } from "../lib/transfers";
import { CopyButton } from "./ShareForm";
import TransferList from "./TransferList";
import { Button, ErrorText, formatBytes } from "./ui";

// What someone with a share link sees. Needs no account.
const SharedPage = ({ secret }) => {
    const [share, setShare] = useState(null);
    const [error, setError] = useState("");
    const transfers = useSyncExternalStore(subscribe, getTransfers);
    const busy = transfers.some((t) => t.state === "active" || t.state === "queued");

    useEffect(() => {
        openShare(secret).then(setShare, (err) => setError(err.message));
        const warn = (e) => isBusy() && e.preventDefault();
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [secret]);

    return (
        <main className="min-h-screen bg-gray-900 text-gray-100 p-4">
            <div className="max-w-2xl mx-auto py-8 space-y-4">
                <h1 className="text-xl font-bold">Shared with you</h1>
                <ErrorText>{error}</ErrorText>
                {!share && !error && <p className="text-gray-400">Loading…</p>}
                {share?.file && (
                    <div className="bg-gray-800 rounded p-4 flex flex-wrap items-center gap-4">
                        <FileText className="w-6 h-6 shrink-0 text-gray-400" />
                        <div className="flex-1 min-w-0">
                            <p className="font-semibold break-words">{share.file.meta.name}</p>
                            <p className="text-sm text-gray-400">{formatBytes(share.file.meta.size)}</p>
                        </div>
                        <Button look="primary" disabled={busy} onClick={() => download(share.file)}>
                            <Download className="w-4 h-4" />
                            Download
                        </Button>
                    </div>
                )}
                {share?.text !== undefined && (
                    <>
                        <pre
                            data-testid="shared-text"
                            className="bg-gray-800 rounded p-4 whitespace-pre-wrap break-words text-sm"
                        >
                            {share.text}
                        </pre>
                        <CopyButton text={share.text} label="Copy text" />
                    </>
                )}
                <TransferList transfers={transfers} />
                {share && (
                    <p className="text-xs text-gray-400">
                        This link stops working {new Date(share.expires_at * 1000).toLocaleString()}.
                    </p>
                )}
            </div>
        </main>
    );
};

export default SharedPage;
