import React, { useEffect, useRef, useState } from "react";
import { api } from "../../services/api";
import { v4 as uuidv4 } from "uuid";
import { UploadCloud, FileText, Image, Video } from "lucide-react";

const FileUpload = () => {
    const fileInputRef = useRef(null);
    const [selectedFile, setSelectedFile] = useState(null);
    const [isFileSubmitted, setIsFileSubmitted] = useState(false);
    const [dragActive, setDragActive] = useState(false);

    const MAX_PARALLEL_UPLOAD = 3;

    useEffect(() => {
        if (isFileSubmitted) {
            setSelectedFile(null);
            setIsFileSubmitted(false);
        }
    }, [isFileSubmitted]);

    const handleButtonClick = () => {
        fileInputRef.current.click();
    };

    const handleFileChange = (e) => {
        if (e.target.files.length > 0) {
            setSelectedFile(e.target.files[0]);
        }
    };

    // Drag & Drop handlers
    const handleDragOver = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragActive(true);
    };
    const handleDragLeave = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragActive(false);
    };
    const handleDrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragActive(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            setSelectedFile(e.dataTransfer.files[0]);
        }
    };

    const submitFileConcurrent = async () => {
        if (!selectedFile) return;
        const CHUNK_SIZE = 20 * 1024 * 1024;
        const totalChunks = Math.ceil(selectedFile.size / CHUNK_SIZE);
        const fileId = uuidv4();
        const uploadQueue = [];
        for (let i = 0; i < totalChunks; i++) {
            const start = i * CHUNK_SIZE;
            const end = Math.min(start + CHUNK_SIZE, selectedFile.size);
            const chunk = selectedFile.slice(start, end);
            const chunkFormData = new FormData();
            chunkFormData.append(
                "chunk",
                chunk,
                `${selectedFile.name}_chunk_${i}`
            );
            chunkFormData.append("file_id", fileId);
            chunkFormData.append("total_chunks", totalChunks);
            chunkFormData.append("file_size", selectedFile.size);
            uploadQueue.push(() =>
                api.post("/upload/chunked", chunkFormData, {
                    headers: { "Content-Type": "multipart/form-data" },
                })
            );
        }
        const concurrentUpload = async (tasks, max = MAX_PARALLEL_UPLOAD) => {
            const results = [];
            const running = new Set();
            for (const task of tasks) {
                const p = task().then((res) => {
                    running.delete(p);
                    return res;
                });
                results.push(p);
                running.add(p);
                if (running.size >= max) await Promise.race(running);
            }
            await Promise.all(running);
            await Promise.all(results);
        };
        await concurrentUpload(uploadQueue);
        setIsFileSubmitted(true);
    };

    return (
        <div className="bg-gray-900 text-gray-100 rounded-xl shadow-lg p-6 max-w-md w-full flex flex-col items-center">
            <div className="text-lg font-bold mb-4 flex items-center gap-2">
                <UploadCloud className="w-5 h-5 text-blue-300" />
                File Upload
            </div>
            <div
                className={`w-full flex flex-col items-center justify-center border-2 rounded-xl border-dashed transition-all duration-200
                    ${dragActive ? "border-blue-400 bg-gray-800" : "border-gray-700 bg-gray-900"}
                    py-8 mb-6 cursor-pointer`}
                onClick={handleButtonClick}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                tabIndex={0}
                role="button"
            >
                <UploadCloud className={`mx-auto mb-2 w-10 h-10 ${dragActive ? "text-blue-400" : "text-blue-300"} transition-colors`} />
                <div className="text-center font-medium mb-1">
                    Drag & drop files here
                </div>
                <div className="text-center text-sm text-gray-400 mb-3">
                    or click to browse
                </div>
                <button
                    type="button"
                    className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-500 transition-colors font-semibold"
                    onClick={handleButtonClick}
                    onMouseEnter={e => e.currentTarget.classList.add("scale-105")}
                    onMouseLeave={e => e.currentTarget.classList.remove("scale-105")}
                >
                    Choose Files
                </button>
                <div className="mt-3 text-xs text-gray-500 text-center">
                    Supports large files with chunked upload to Telegram cloud storage
                </div>
                <input
                    type="file"
                    ref={fileInputRef}
                    style={{ display: "none" }}
                    onChange={handleFileChange}
                />
            </div>
            {selectedFile && (
                <div className="mb-4 w-full">
                    <div className="mb-2">
                        {selectedFile.type.startsWith("image/") ? (
                            <div className="flex items-center gap-2">
                                <Image className="w-6 h-6 text-blue-400" />
                                <img
                                    src={URL.createObjectURL(selectedFile)}
                                    alt="preview"
                                    className="rounded-lg border border-gray-700 w-full max-h-40 object-contain"
                                />
                            </div>
                        ) : selectedFile.type.startsWith("video/") ? (
                            <div className="flex items-center gap-2">
                                <Video className="w-6 h-6 text-purple-400" />
                                <video
                                    src={URL.createObjectURL(selectedFile)}
                                    controls
                                    className="rounded-lg border border-gray-700 w-full max-h-40 object-contain"
                                />
                            </div>
                        ) : (
                            <div className="flex items-center gap-2 bg-gray-800 p-2 rounded">
                                <FileText className="w-6 h-6 text-gray-400" />
                                <span>{selectedFile.name}</span>
                            </div>
                        )}
                    </div>
                    <button
                        onClick={submitFileConcurrent}
                        className="w-full px-4 py-2 rounded bg-green-700 hover:bg-green-600 transition-colors flex items-center gap-2 font-semibold"
                        onMouseEnter={e => e.currentTarget.classList.add("scale-105")}
                        onMouseLeave={e => e.currentTarget.classList.remove("scale-105")}
                    >
                        <UploadCloud className="w-4 h-4" />
                        Upload File
                    </button>
                </div>
            )}
        </div>
    );
};

export default FileUpload;