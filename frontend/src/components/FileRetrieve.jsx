import React, { useEffect, useRef, useState } from "react";
import { api } from "../../services/api";
import {
    Download,
    Play,
    Pause,
    FileText,
    CheckCircle,
    AlertCircle,
    HardDrive,
    Zap,
} from "lucide-react";
import axios from "axios";

const FileRetrieve = () => {
    const [files, setFiles] = useState(null);

    const [totalChunks, setTotalChunks] = useState("");
    const [chunks, setChunks] = useState([]);
    const [downloading, setDownloading] = useState(false);
    const [progress, setProgress] = useState(0);
    const [memoryUsage, setMemoryUsage] = useState(0);
    const [streamingMode, setStreamingMode] = useState("ordered"); // 'ordered' or 'immediate'

    const abortControllerRef = useRef(null);
    const streamRef = useRef(null);
    const writerRef = useRef(null);
    const chunkBufferRef = useRef(new Map()); // Stores out-of-order chunks temporarily
    const nextChunkIdRef = useRef(0); // Tracks which chunk should be written next
    const completedChunksRef = useRef(new Set()); // Track completed chunks

    useEffect(() => {
        const storedFiles = sessionStorage.getItem("files");
        if (!storedFiles) {
            retrieveFilesInfos();
        } else {
            if (!files) {
                const fileMap = new Map(JSON.parse(storedFiles));
                setFiles(fileMap);
            }
        }
    }, [files]);

    const retrieveFilesInfos = async () => {
        try {
            const response = await api.get("/getdb", {
                headers: {
                    accept: "application/json",
                },
            });
            sessionStorage.setItem("files", JSON.stringify(response.data));
            const fileMap = new Map(response.data);
            setFiles(fileMap);
        } catch (error) {
            console.error("An error occured:", error);
        }
    };

    const downloadFileSequential = async (fileId) => {
        try {
            const response = await api.get("/file/get", {
                headers: {
                    accept: "application/octet-stream",
                },
                params: {
                    file_id: fileId,
                },
                responseType: "blob",
            });

            const url = window.URL.createObjectURL(new Blob([response.data]));

            const disposition = response.headers["content-disposition"];
            const filenameMatch = disposition?.match(
                /filename\*=UTF-8''([^;]+)|filename="?([^"]+)"?/
            );
            const filename = filenameMatch
                ? decodeURIComponent(filenameMatch[1] || filenameMatch[2])
                : "downloaded-file";

            const link = document.createElement("a");
            link.href = url;
            link.setAttribute("download", filename);

            document.body.appendChild(link);
            link.click();
            link.remove();
            window.URL.revokeObjectURL(url);
        } catch (error) {
            console.error("File download failed:", error);
        }
    };

    const downloadFileConcurrent = async (fileId, filename) => {
        try {
            const response = await api.get("/file/get/get-chunk-info", {
                headers: {
                    accept: "application/json",
                },
                params: {
                    file_id: fileId,
                },
            });
            const chunkMap = response.data;

            const downloads = await Promise.all(
                chunkMap.map(async (chunk) => {
                    const response = await api.get("/file/get/chunk", {
                        params: {
                            chunk_id: chunk.chunk_id,
                        },
                        responseType: "arraybuffer",
                    });
                    return { id: chunk.idx, buffer: response.data };
                })
            );

            downloads.sort((a, b) => a.id - b.id);
            const total = downloads.reduce((acc, chunk) => {
                const tmp = new Uint8Array(
                    acc.byteLength + chunk.buffer.byteLength
                );
                tmp.set(new Uint8Array(acc), 0);
                tmp.set(new Uint8Array(chunk.buffer), acc.byteLength);
                return tmp.buffer;
            }, new ArrayBuffer(0));

            const blob = new Blob([total]);
            const link = document.createElement("a");
            link.href = window.URL.createObjectURL(blob);
            link.download = filename;
            link.click();
            link.remove();
            window.URL.revokeObjectURL(link);
        } catch (error) {
            console.error("An error occured:", error);
        }
    };
    const initializeFileWriter = async () => {
        try {
            const chunks = [];
            streamRef.current = new WritableStream({
                write(chunk) {
                    chunks.push(chunk);
                    setMemoryUsage((prev) => prev + chunk.length);
                },
                close() {
                    streamRef.current.finalChunks = chunks;
                },
            });

            writerRef.current = streamRef.current.getWriter();
            return "firefox";
        } catch (error) {
            throw new Error("Failed to initialize fiel Writer: " + error);
        }
    };

    const writeChunkInOrder = async (chunkId, data) => {
        chunkBufferRef.current.set(chunkId, data);

        while (chunkBufferRef.current.has(nextChunkIdRef.current)) {
            const chunkData = chunkBufferRef.current.get(
                nextChunkIdRef.current
            );
            try {
                await writerRef.current.write(chunkData);

                chunkBufferRef.current.delete(nextChunkIdRef.current);
                completedChunksRef.current.add(nextChunkIdRef.current);
                nextChunkIdRef.current++;
            } catch (error) {
                throw new Error(
                    `Failed to write chunk ${nextChunkIdRef.current}; ${error.message}}`
                );
            }
        }
    };

    const writeChunkImmediately = async (chunkId, data) => {
        try {
            await writerRef.current.write(data);
            completedChunksRef.current.add(chunkId);
        } catch (error) {
            throw new Error(
                `Failed to write chunk ${nextChunkIdRef.current}: ${error.message}`
            );
        }
    };

    const initializeChunks = async (fileId, filename) => {
        try {
            const response = await api.get("/file/get/get-chunk-info", {
                params: {
                    file_id: fileId,
                },
            });
            const chunksData = response.data;

            setTotalChunks(chunksData.length);

            const chunkList = chunksData.map((chunk) => {
                return {
                    idx: chunk.idx,
                    chunk_id: chunk.chunk_id,
                    status: "pending",
                    progress: 0,
                    downloaded: false,
                    written: false,
                    size: 0,
                };
            });

            chunkList.sort((a, b) => a.idx - b.idx);

            setChunks(chunkList);
            setProgress(0);
            setMemoryUsage(0);

            chunkBufferRef.current.clear();
            nextChunkIdRef.current = 0;
            completedChunksRef.current.clear();

            console.log(
                `Loaded ${chunkList.length} chunks for file ${filename}`
            );
        } catch (error) {
            if (error.response?.status == 404) {
                alert("File not found");
            } else {
                alert(
                    "Error fetching chunk info: " +
                        (error.response?.data?.error || error.message)
                );
            }
        }
    };

    const downloadChunk = async (chunk) => {
        try {
            const response = await api.get("/file/get/chunk", {
                params: {
                    chunk_id: chunk.chunk_id,
                },
                responseType: "arraybuffer",
                signal: abortControllerRef.current?.signal,
                onDownloadProgress: (ProgressEvent) => {
                    if (ProgressEvent.total) {
                        const progressPercent =
                            (ProgressEvent.loaded / ProgressEvent.total) * 100;
                        setChunks((prev) =>
                            prev.map((c) =>
                                c.idx === chunk.idx
                                    ? {
                                          ...c,
                                          progress: progressPercent,
                                          status: "downloading",
                                          size: ProgressEvent.total,
                                      }
                                    : c
                            )
                        );
                    }
                },
            });

            const contentLength = response.headers.get("content-length");
            // 20MB default size
            const expectedSize = contentLength
                ? parseInt(contentLength)
                : 20 * 1024 * 1024;

            setChunks((prev) =>
                prev.map((c) =>
                    c.idx === chunk.idx ? { ...c, size: expectedSize } : c
                )
            );

            const combinedData = new Uint8Array(response.data);
            const totalSize = combinedData.length;

            setChunks((prev) =>
                prev.map((c) =>
                    c.idx === chunk.idx
                        ? {
                              ...c,
                              status: "downloaded",
                              downloaded: true,
                              progress: 100,
                              size: totalSize,
                          }
                        : c
                )
            );

            if (streamingMode === "ordered") {
                await writeChunkInOrder(chunk.idx, combinedData);
            } else {
                await writeChunkImmediately(chunk.idx, combinedData);
            }

            setChunks((prev) =>
                prev.map((c) =>
                    c.idx == chunk.idx
                        ? { ...c, status: "completed", written: true }
                        : c
                )
            );

            return true;
        } catch (error) {
            if (axios.isCancel(error)) {
                throw new Error("AbortError");
            }
            setChunks((prev) =>
                prev.map((c) =>
                    c.idx == chunk.idx
                        ? { ...c, status: "error", progress: 0 }
                        : c
                )
            );

            const errorMessage = error.response?.data?.error || error.message;
            throw new Error(
                `Chunk ${chunk.idx} failed to download: ${errorMessage}`
            );
        }
    };

    const startConcurrentDownload = async (fileId, filename) => {
        if (chunks.length === 0) {
            await initializeChunks(fileId, filename);
            return;
        }

        setDownloading(true);
        abortControllerRef.current = new AbortController();

        try {
            await initializeFileWriter();

            const maxConcurrent = Math.min(
                4,
                Math.max(2, Math.ceil(chunks.length / 15))
            );

            console.log(
                `Start downloading with ${maxConcurrent} parallel streams`
            );

            let completedCount = 0;
            const downloadPromises = [];

            const semaphore = Array(maxConcurrent).fill(Promise.resolve());

            for (let i = 0; i < chunks.length; i++) {
                const chunk = chunks[i];
                const semIndex = i % maxConcurrent;
                const downloadPromise = semaphore[semIndex].then(async () => {
                    if (abortControllerRef.current.signal.aborted) return;
                    try {
                        await downloadChunk(chunk);
                        completedCount++;
                        setProgress((completedCount / chunks.length) * 100);
                    } catch (error) {
                        if (error.message !== "AbortError") {
                            console.error(
                                `Chunk ${chunk.idx} failed to download:`,
                                error
                            );
                            if (
                                !error.response &&
                                !error.message.includes("Network Error")
                            ) {
                                throw error;
                            }
                        }
                    }
                });

                semaphore[semIndex] = downloadPromise;
                downloadPromises.push(downloadPromise);
            }

            const results = await Promise.allSettled(downloadPromises);

            const failures = results.filter(
                (r) => r.status === "rejected"
            ).length;

            if (failures > 0) {
                console.warn(`${failures} chunks failed to download`);
            }

            await writerRef.current.close();

            if (streamRef.current.finalChunks) {
                const blob = new Blob(streamRef.current.finalChunks, {
                    type: "application/octet-stream",
                });

                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = filename || "downloaded-file";
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);

                alert("File download complete");
            }
        } catch (error) {
            if (!axios.isCancel(error) && error.message !== "AbortError") {
                alert(
                    "Download failed: " +
                        (error.response?.data?.error || error.message)
                );
            }
        } finally {
            setDownloading(false);
            // Don't reset memory usage immediately to show final size
            setTimeout(() => setMemoryUsage(0), 2000);
        }
    };

    const stopDownload = () => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
        }

        if (writerRef.current) {
            writerRef.current.close().catch(() => {});
        }

        setDownloading(false);
    };

    const resetDownload = () => {
        setChunks([]);
        setProgress(0);
        setMemoryUsage(0);
        chunkBufferRef.current.clear();
        nextChunkIdRef.current = 0;
        completedChunksRef.current.clear();
    };

    const formatBytes = (bytes) => {
        if (bytes === 0) return "0 B";
        const k = 1024;
        const sizes = ["B", "KB", "MB", "GB"];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
    };

    const getStatusIcon = (status) => {
        switch (status) {
            case "completed":
                return <CheckCircle className="w-4 h-4 text-green-500" />;
            case "downloaded":
                return <CheckCircle className="w-4 h-4 text-blue-500" />;
            case "error":
                return <AlertCircle className="w-4 h-4 text-red-500" />;
            case "downloading":
                return (
                    <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                );
            default:
                return (
                    <div className="w-4 h-4 border-2 border-gray-300 rounded-full" />
                );
        }
    };

    const getmMemoryPressure = () => {
        if (memoryUsage > 500 * 1024 * 1024) return "high";
        if (memoryUsage > 100 * 1024 * 1024) return "medium";
        return "low";
    };

    const getTotalFileSize = () => {
        return chunks.reduce((sum, chunk) => sum + (chunk.size || 0), 0);
    };

    return (
        <>
            <div
                style={{
                    padding: "1rem",
                    border: "1px solid #ccc",
                    borderRadius: 15,
                    width: "auto",
                    height: 600,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                }}
            >
                <div>File Retrieve interface</div>

                <button onClick={() => retrieveFilesInfos()}>
                    Retrieve File
                </button>
                <div
                    style={{
                        width: "100%",
                        marginTop: "1rem",
                        overflowY: "auto",
                        flex: 1,
                    }}
                >
                    {files && files.size > 0 ? (
                        Array.from(files).map(([id, name], idx) => (
                            <div key={idx}>
                                <div
                                    style={{
                                        padding: "0.5rem",
                                        borderBottom: "1px solid #eee",
                                        marginBottom: "0.5rem",
                                        borderRadius: "8px",
                                        background: "#fafafa",
                                        boxShadow: "0 1px 2px rgba(0,0,0,0.03)",
                                        transition: "background 0.2s",
                                        cursor: "pointer",
                                    }}
                                    onMouseEnter={(e) =>
                                        (e.currentTarget.style.background =
                                            "#e3f2fd")
                                    }
                                    onMouseLeave={(e) =>
                                        (e.currentTarget.style.background =
                                            "#fafafa")
                                    }
                                    onClick={() => {
                                        startConcurrentDownload(id, name);
                                    }}
                                >
                                    {name}
                                </div>
                                <button
                                    onClick={() => {
                                        initializeChunks(id, name);
                                    }}
                                >
                                    initialize Download
                                </button>
                            </div>
                        ))
                    ) : (
                        <div>No files found.</div>
                    )}
                </div>
            </div>
        </>
    );
};

export default FileRetrieve;
