import { useCallback, useEffect, useRef, useState } from "react";
import { FileUp, FolderUp, UploadCloud } from "lucide-react";
import { readDrop, readFolderInput } from "../lib/folders";
import { upload } from "../lib/transfers";
import TransferList from "./TransferList";
import { Button, ErrorText } from "./ui";

const FileUpload = ({ session, pending, transfers, onChange }) => {
    const fileInput = useRef(null);
    const folderInput = useRef(null);
    const [dragActive, setDragActive] = useState(false);
    const [error, setError] = useState("");

    const start = useCallback(
        (sources) => sources.forEach((source) => upload(source, session, pending, onChange)),
        [session, pending, onChange]
    );

    // The whole window accepts files. Other drags, like selected text, are left alone.
    useEffect(() => {
        const hasFiles = (e) => e.dataTransfer?.types.includes("Files");
        let timer;
        const hide = () => {
            clearTimeout(timer);
            setDragActive(false);
        };
        const over = (e) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            setDragActive(true);
            // Dragover repeats for as long as the drag lasts. If it stops, the drag
            // was cancelled, which browsers don't always report.
            clearTimeout(timer);
            timer = setTimeout(hide, 1000);
        };
        const leave = (e) => {
            // Moving between elements also fires this; null means it left the window.
            if (!e.relatedTarget) hide();
        };
        const drop = async (e) => {
            hide();
            if (!hasFiles(e)) return;
            e.preventDefault();
            setError("");
            try {
                start(await readDrop(e.dataTransfer));
            } catch (err) {
                setError(`Couldn't read what you dropped: ${err.message}`);
            }
        };
        const listeners = { dragenter: over, dragover: over, dragleave: leave, drop };
        for (const [type, fn] of Object.entries(listeners)) window.addEventListener(type, fn);
        return () => {
            clearTimeout(timer);
            for (const [type, fn] of Object.entries(listeners)) window.removeEventListener(type, fn);
        };
    }, [start]);

    return (
        <section className="space-y-4">
            <h2 className="text-lg font-bold flex items-center gap-2">
                <UploadCloud className="w-5 h-5 text-blue-300" />
                Upload
            </h2>
            {dragActive && (
                <div
                    data-testid="drop-overlay"
                    className="fixed inset-0 m-0 z-50 pointer-events-none flex items-center justify-center bg-gray-900/90 p-4"
                >
                    <div className="w-full h-full flex flex-col items-center justify-center gap-4 border-4 border-dashed border-blue-400 rounded-xl">
                        <UploadCloud className="w-16 h-16 text-blue-300" />
                        <p className="text-xl font-bold text-center">Drop to upload</p>
                    </div>
                </div>
            )}
            <div className="flex flex-col items-center gap-4 border-2 border-dashed border-gray-700 rounded-xl p-8 pointer-coarse:p-4">
                <p className="text-center pointer-coarse:hidden">Drop files or folders anywhere on this page</p>
                <div className="flex flex-wrap justify-center gap-2">
                    <Button look="primary" onClick={() => fileInput.current.click()}>
                        <FileUp className="w-4 h-4" />
                        Choose files
                    </Button>
                    <Button onClick={() => folderInput.current.click()}>
                        <FolderUp className="w-4 h-4" />
                        Choose folder
                    </Button>
                </div>
                <p className="text-xs text-gray-400 text-center">
                    Encrypted on this device before upload. Folders are saved as one zip file.
                </p>
                <input
                    ref={fileInput}
                    data-testid="file-input"
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                        start([...e.target.files].map((file) => ({ file })));
                        e.target.value = "";
                    }}
                />
                <input
                    ref={folderInput}
                    data-testid="folder-input"
                    type="file"
                    webkitdirectory=""
                    hidden
                    onChange={(e) => {
                        start(readFolderInput([...e.target.files]));
                        e.target.value = "";
                    }}
                />
            </div>
            <ErrorText>{error}</ErrorText>
            <TransferList transfers={transfers.filter((t) => t.kind === "upload")} />
        </section>
    );
};

export default FileUpload;
