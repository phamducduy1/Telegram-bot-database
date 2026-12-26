import { useRef, useState } from "react";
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

    const start = (sources) =>
        sources.forEach((source) => upload(source, session, pending, onChange));

    const handleDrop = async (e) => {
        e.preventDefault();
        setDragActive(false);
        setError("");
        try {
            start(await readDrop(e.dataTransfer));
        } catch (err) {
            setError(`Couldn't read what you dropped: ${err.message}`);
        }
    };

    return (
        <section className="space-y-4">
            <h2 className="text-lg font-bold flex items-center gap-2">
                <UploadCloud className="w-5 h-5 text-blue-300" />
                Upload
            </h2>
            <div
                data-testid="dropzone"
                className={`flex flex-col items-center gap-4 border-2 border-dashed rounded-xl p-8 transition-colors ${
                    dragActive ? "border-blue-400 bg-gray-800" : "border-gray-700"
                }`}
                onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={handleDrop}
            >
                <p className="text-center">Drop files or folders here</p>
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
