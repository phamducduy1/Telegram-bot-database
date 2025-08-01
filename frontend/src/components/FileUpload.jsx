import React, { useEffect, useRef, useState } from "react";
import { api, API_URL } from "../../services/api";
import { v4 as uuidv4 } from "uuid";

const FileUpload = ({ onFileSelect }) => {
    const fileInputRef = useRef(null);
    const [selectedFile, setSelectedFile] = useState(null);
    const [isFileSubmitted, setIsFileSubmitted] = useState(false);
    const [isZoomed, setIsZoomed] = useState(false);
    
    const MAX_PARALLEL_UPLOAD = 3;

    useEffect(() => {
        if (isFileSubmitted) {
            setSelectedFile(null);
            setIsFileSubmitted(false);
        }
    }, [isFileSubmitted]);

    const handleImageClick = () => {
        setIsZoomed(true);
    };

    const handleZoomClose = () => {
        setIsZoomed(false);
    };
    const handleButtonClick = () => {
        fileInputRef.current.click();
    };

    const handleFileChange = (e) => {
        if (e.target.files.length > 0) {
            setSelectedFile(e.target.files[0]);
            if (onFileSelect) {
                onFileSelect(e.target.files[0]);
            }
        }
    };
    const submitFile = async () => {
        if (!selectedFile) return;
        const formData = new FormData();
        formData.append("file", selectedFile);

        const CHUNK_SIZE = 20 * 1024 * 1024; // 20MB
        const totalChunks = Math.ceil(selectedFile.size / CHUNK_SIZE);
        const fileId = uuidv4();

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

            // Send each chunk asynchronously
            await api.post("/upload/chunked", chunkFormData, {
                headers: {
                    "Content-Type": "multipart/form-data",
                },
            });
        }
        setIsFileSubmitted(true);
    };

    const submitFileConcurrent = async () => {
        if (!selectedFile) return;
        const formData = new FormData();
        formData.append("file", selectedFile);

        const CHUNK_SIZE = 20 * 1024 * 1024; // 20MB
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

            uploadQueue.push(() =>
                api.post("/upload/chunked", chunkFormData, {
                    headers: {
                        "Content-Type": "multipart/form-data",
                    },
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
        console.log("Upload complete.");
        setIsFileSubmitted(true);
    };

    return (
        <div
            style={{
                padding: "1rem",
                border: "1px solid #ccc",
                borderRadius: 15,
                maxWidth: 300,
            }}
        >
            <input
                type="file"
                ref={fileInputRef}
                style={{ display: "none" }}
                onChange={handleFileChange}
            />
            {selectedFile && (
                <div style={{ marginBottom: "1rem" }}>
                    {/* File Preview */}
                    {selectedFile.type.startsWith("image/") ? (
                        <img
                            src={URL.createObjectURL(selectedFile)}
                            alt="preview"
                            style={{
                                width: "100%",
                                height: "auto",
                                display: "block",
                                marginBottom: 8,
                                cursor: "zoom-in",
                            }}
                            onClick={handleImageClick}
                        />
                    ) : selectedFile.type.startsWith("video/") ? (
                        <video
                            src={URL.createObjectURL(selectedFile)}
                            controls
                            style={{
                                width: "100%",
                                height: "auto",
                                display: "block",
                                marginBottom: 8,
                                cursor: "pointer",
                            }}
                        />
                    ) : (
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                marginBottom: 8,
                                background: "#f5f5f5",
                                padding: "0.5rem",
                                borderRadius: 4,
                            }}
                        >
                            <span
                                style={{
                                    fontSize: 32,
                                    marginRight: 8,
                                }}
                                role="img"
                                aria-label="file"
                            >
                                📄
                            </span>
                            <span>{selectedFile.name}</span>
                        </div>
                    )}
                    <button
                        onClick={submitFileConcurrent}
                        style={{
                            padding: "0.5rem 1rem",
                            marginBottom: 8,
                            display: "block",
                            width: "100%",
                        }}
                    >
                        Upload File
                    </button>
                </div>
            )}
            <button
                onClick={handleButtonClick}
                style={{ padding: "0.5rem 1rem" }}
            >
                Choose File
            </button>
        </div>
    );
};

export default FileUpload;
