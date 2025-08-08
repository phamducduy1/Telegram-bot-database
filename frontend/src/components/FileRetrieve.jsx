import React, { useEffect, useRef, useState } from "react";
import { api } from "../../services/api";
import {
    Download,
    CheckCircle,
    AlertCircle,
    HardDrive,
    Loader2,
    FileText,
} from "lucide-react";
import axios from "axios";

const MAX_PARRALEL_DOWNLOAD = 4;

const FileRetrieve = () => {
    const [files, setFiles] = useState(null);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [chunks, setChunks] = useState([]);
    const [memoryUsage, setMemoryUsage] = useState(0);
    const [downloadingFileId, setDownloadingFileId] = useState(null);

    const abortControllerRef = useRef(null);
    const streamRef = useRef(null);
    const writerRef = useRef(null);
    const chunkBufferRef = useRef(new Map());
    const nextChunkIdRef = useRef(0);

    useEffect(() => {
        retrieveFilesInfos();

        // Cleanup abort controllers on unmount
        return () => {
            abortControllerRef.current?.abort();
        };
    }, []);

    const retrieveFilesInfos = async () => {
        setIsRefreshing(true);
        try {
            const response = await api.get("/getdb", {
                headers: { accept: "application/json" },
            });
            const fileData = response.data.sort((a, b) => b[3] - a[3]);
            const fileMap = new Map(
                fileData.map(([file_id, filename, file_size, upload_time]) => [
                    file_id,
                    { name: filename, size: file_size, upload_time },
                ])
            );
            setFiles(fileMap);
        } catch (error) {
            console.error("An error occurred:", error);
        } finally {
            setIsRefreshing(false);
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
            const chunksArr = [];
            streamRef.current = new WritableStream({
                write(chunk) {
                    chunksArr.push(chunk);
                    setMemoryUsage((prev) => {
                        console.log(prev);
                        return prev + chunk.length;
                    });
                },
                close() {
                    streamRef.current.finalChunks = chunksArr;
                },
            });
            writerRef.current = streamRef.current.getWriter();
        } catch (error) {
            throw new Error("Failed to initialize file Writer: " + error);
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
                nextChunkIdRef.current++;
            } catch (error) {
                throw new Error(
                    `Failed to write chunk ${nextChunkIdRef.current}; ${error.message}`
                );
            }
        }
    };

    const initializeChunks = async (fileId) => {
        try {
            const response = await api.get("/file/get/get-chunk-info", {
                params: { file_id: fileId },
            });
            const chunksData = response.data;
            const chunkList = chunksData.map((chunk) => ({
                idx: chunk.idx,
                chunk_id: chunk.chunk_id,
                status: "pending",
                progress: 0,
                size: 0,
            }));
            chunkList.sort((a, b) => a.idx - b.idx);
            setMemoryUsage(0);
            chunkBufferRef.current.clear();
            nextChunkIdRef.current = 0;
            return chunkList;
        } catch (error) {
            alert(
                "Error fetching chunk info: " +
                    (error.response?.data?.error || error.message)
            );
            return [];
        }
    };

    const downloadChunk = async (chunk) => {
        try {
            const response = await api.get("/file/get/chunk", {
                params: { chunk_id: chunk.chunk_id },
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
            const contentLength = response.headers.get
                ? response.headers.get("content-length")
                : response.headers["content-length"];
            const expectedSize = contentLength
                ? parseInt(contentLength)
                : 20 * 1024 * 1024;
            setChunks((prev) =>
                prev.map((c) =>
                    c.idx === chunk.idx ? { ...c, size: expectedSize } : c
                )
            );
            const combinedData = new Uint8Array(response.data);
            setChunks((prev) =>
                prev.map((c) =>
                    c.idx === chunk.idx
                        ? {
                              ...c,
                              status: "downloaded",
                              progress: 100,
                              size: combinedData.length,
                          }
                        : c
                )
            );
            await writeChunkInOrder(chunk.idx, combinedData);
            setChunks((prev) =>
                prev.map((c) =>
                    c.idx === chunk.idx ? { ...c, status: "completed" } : c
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
        setDownloadingFileId(fileId);
        abortControllerRef.current = new AbortController();

        // Get chunk list and update state immediately
        const chunkList = await initializeChunks(fileId);
        setChunks(chunkList);

        try {
            await initializeFileWriter();
            const maxConcurrent = MAX_PARRALEL_DOWNLOAD;
            const downloadPromises = [];
            const semaphore = Array(maxConcurrent).fill(Promise.resolve());
            for (let i = 0; i < chunkList.length; i++) {
                const chunk = chunkList[i];
                const semIndex = i % maxConcurrent;
                const downloadPromise = semaphore[semIndex].then(async () => {
                    if (abortControllerRef.current.signal.aborted) return;
                    try {
                        await downloadChunk(chunk);
                    } catch (error) {
                        if (error.message !== "AbortError") {
                            console.error(
                                `Chunk ${chunk.idx} failed to download:`,
                                error
                            );
                        }
                    }
                });
                semaphore[semIndex] = downloadPromise;
                downloadPromises.push(downloadPromise);
            }
            await Promise.allSettled(downloadPromises);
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
            }
        } catch (error) {
            if (!axios.isCancel(error) && error.message !== "AbortError") {
                alert(
                    "Download failed: " +
                        (error.response?.data?.error || error.message)
                );
            }
        } finally {
            setTimeout(() => setMemoryUsage(0), 2000);
            setDownloadingFileId(null);
        }
    };

    const stopDownload = () => {
        abortControllerRef.current?.abort();
        writerRef.current?.close().catch(() => {});
        setDownloadingFileId(null);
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
                    <Loader2 className="w-4 h-4 text-blue-400 animate-spin" />
                );
            default:
                return <FileText className="w-4 h-4 text-gray-400" />;
        }
    };

    return (
        <div className="bg-gray-900 text-gray-100 rounded-xl shadow-lg p-6 w-full h-[600px] flex flex-col items-center justify-start">
            <div className="flex flex-row items-center justify-between mb-6 w-[70%]">
                <h2 className="text-2xl font-bold flex items-center gap-3">
                    <HardDrive className="w-5 h-5 text-blue-400" size={28} />
                    File Downloads
                </h2>
                <button
                    className="px-4 py-2 rounded bg-gray-700 hover:bg-blue-600 transition-colors font-semibold"
                    onClick={retrieveFilesInfos}
                    disabled={isRefreshing}
                    onMouseEnter={(e) =>
                        e.currentTarget.classList.add("scale-105")
                    }
                    onMouseLeave={(e) =>
                        e.currentTarget.classList.remove("scale-105")
                    }
                >
                    {isRefreshing ? (
                        <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                    ) : null}
                    Refresh
                </button>
            </div>
            <div className="w-full flex-1 overflow-y-auto">
                {files && files.size > 0 ? (
                    Array.from(files).map(([id, fileData], idx) => (
                        <div
                            key={id}
                            className={`mb-4 p-4 rounded-lg bg-gray-800 shadow flex flex-col gap-2 border border-gray-700 ${
                                downloadingFileId === id
                                    ? "border-blue-500"
                                    : ""
                            }`}
                        >
                            <div className="flex items-center gap-2">
                                <FileText className="w-5 h-5 text-gray-400" />
                                <span className="font-semibold">
                                    {fileData.name}
                                </span>
                            </div>
                            <div className="flex gap-4 text-sm text-gray-400">
                                <span>Size: {formatBytes(fileData.size)}</span>
                                <span>
                                    Uploaded:{" "}
                                    {new Date(
                                        fileData.upload_time * 1000
                                    ).toLocaleString()}
                                </span>
                            </div>
                            <div className="flex flex-r gap-5 justify-between">
                                <button
                                    className={`mt-2 px-4 py-2 rounded bg-blue-600 hover:bg-blue-500 transition-colors flex items-center gap-2 w-full justify-center font-semibold ${
                                        downloadingFileId === id
                                            ? "opacity-50 cursor-not-allowed"
                                            : ""
                                    }`}
                                    disabled={downloadingFileId === id}
                                    onClick={() =>
                                        startConcurrentDownload(
                                            id,
                                            fileData.name
                                        )
                                    }
                                    onMouseEnter={(e) => {
                                        e.currentTarget.classList.add(
                                            "scale-105"
                                        );
                                        e.currentTarget.title =
                                            "Slower but controlled download";
                                    }}
                                    onMouseLeave={(e) => {
                                        e.currentTarget.classList.remove(
                                            "scale-105"
                                        );
                                        e.currentTarget.title = null;
                                    }}
                                >
                                    <Download className="w-4 h-4" />
                                    {downloadingFileId === id
                                        ? "Downloading..."
                                        : "Download"}
                                </button>
                                <button
                                    className={`mt-2 px-4 py-2 rounded bg-blue-600 hover:bg-blue-500 transition-colors flex items-center gap-2 w-full justify-center font-semibold ${
                                        downloadingFileId === id
                                            ? "opacity-50 cursor-not-allowed"
                                            : ""
                                    }`}
                                    disabled={downloadingFileId === id}
                                    onClick={() =>
                                        downloadFileConcurrent(
                                            id,
                                            fileData.name
                                        )
                                    }
                                    onMouseEnter={(e) => {
                                        e.currentTarget.classList.add(
                                            "scale-105"
                                        );
                                        e.currentTarget.title =
                                            "Fast download might freeze your browser";
                                    }}
                                    onMouseLeave={(e) => {
                                        e.currentTarget.classList.remove(
                                            "scale-105"
                                        );
                                        e.currentTarget.title = null;
                                    }}
                                >
                                    <Download className="w-4 h-4" />
                                    {downloadingFileId === id
                                        ? "Downloading..."
                                        : "Fast Download"}
                                </button>
                            </div>
                            {downloadingFileId === id && chunks.length > 0 && (
                                <div className="mt-2">
                                    <div className="text-xs mb-1 text-gray-400">
                                        Download Progress
                                    </div>
                                    <div className="space-y-1">
                                        {chunks.map((chunk) => (
                                            <div
                                                key={chunk.idx}
                                                className="flex items-center gap-2"
                                            >
                                                {getStatusIcon(chunk.status)}
                                                <div className="flex-1 bg-gray-700 rounded h-2 relative">
                                                    <div
                                                        className={`absolute left-0 top-0 h-2 rounded bg-blue-500`}
                                                        style={{
                                                            width: `${chunk.progress}%`,
                                                        }}
                                                    />
                                                </div>
                                                <span className="text-xs text-gray-400 ml-2">
                                                    {chunk.progress.toFixed(0)}%
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                    <button
                                        className="mt-2 px-2 py-1 rounded bg-red-600 hover:bg-red-500 text-xs font-semibold transition-colors"
                                        onClick={stopDownload}
                                        onMouseEnter={(e) =>
                                            e.currentTarget.classList.add(
                                                "scale-105"
                                            )
                                        }
                                        onMouseLeave={(e) =>
                                            e.currentTarget.classList.remove(
                                                "scale-105"
                                            )
                                        }
                                    >
                                        Cancel Download
                                    </button>
                                </div>
                            )}
                        </div>
                    ))
                ) : (
                    <div className="text-gray-400 text-center mt-8">
                        {isRefreshing ? (
                            <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                        ) : null}
                        No files available
                    </div>
                )}
            </div>
        </div>
    );
};

export default FileRetrieve;
