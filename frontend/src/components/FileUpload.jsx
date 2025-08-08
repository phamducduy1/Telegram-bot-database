import React, { useEffect, useRef, useState } from "react";
import { api } from "../../services/api";
import { v4 as uuidv4 } from "uuid";
import { UploadCloud, FileText, Image, Video, Folder } from "lucide-react";
import imageCompression from "browser-image-compression";
import { zipSync, strToU8 } from "fflate";

const FileUpload = () => {
    const fileInputRef = useRef(null);
    const folderInputRef = useRef(null);
    const [selectedFiles, setSelectedFiles] = useState([]);
    const [isFileSubmitted, setIsFileSubmitted] = useState(false);
    const [dragActive, setDragActive] = useState(false);
    const [uploadProgress, setUploadProgress] = useState({});
    const [isUploading, setIsUploading] = useState(false);

    const MAX_PARALLEL_UPLOAD = 5;

    useEffect(() => {
        if (isFileSubmitted) {
            setSelectedFiles([]);
            setIsFileSubmitted(false);
            setUploadProgress({});
        }
    }, [isFileSubmitted]);

    const handleButtonClick = () => {
        fileInputRef.current.click();
    };

    const handleFolderButtonClick = () => {
        // Use click() on the folder input, which must have webkitdirectory attribute set
        if (folderInputRef.current) {
            // Reset input value so the same folder can be picked again
            folderInputRef.current.value = null;
            folderInputRef.current.click();
        }
    };

    const handleFileChange = (e) => {
        const files = Array.from(e.target.files);
        setSelectedFiles((prev) => [...prev, ...files]);
    };

    const handleFolderChange = async (e) => {
        const files = Array.from(e.target.files);
        if (files.length === 0) return;
        // Only process files with webkitRelativePath (folders)
        const zipObj = {};
        let rootFolder = "";
        for (const file of files) {
            const relativePath = file.webkitRelativePath;
            if (!rootFolder && relativePath) {
                rootFolder = relativePath.split("/")[0];
            }
            if (relativePath && !relativePath.endsWith("/")) {
                const data = new Uint8Array(await file.arrayBuffer());
                zipObj[relativePath] = data;
            }
        }
        if (Object.keys(zipObj).length > 0) {
            const zipped = zipSync(zipObj, { level: 6 });
            const folderName = rootFolder || "folder-upload";
            const zipFile = new File([zipped], `${folderName}.zip`, {
                type: "application/zip",
            });
            setSelectedFiles((prev) => [...prev, zipFile]);
        }
        // Reset the input value to allow re-selection of the same folder
        if (folderInputRef.current) folderInputRef.current.value = null;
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
    const handleDrop = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        setDragActive(false);
        const items = e.dataTransfer.items;
        if (items && items.length > 0) {
            // Gather all entries (files and folders)
            const entries = [];
            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                if (item.webkitGetAsEntry) {
                    entries.push(item.webkitGetAsEntry());
                }
            }
            // Separate files and folders
            const droppedFiles = [];
            const droppedFolders = [];

            for (const entry of entries) {
                if (entry) {
                    if (entry.isDirectory) {
                        droppedFolders.push(entry);
                    } else if (entry.isFile) {
                        droppedFiles.push(entry);
                    }
                }
            }

            // Handle dropped folders (zip each folder separately)
            const zippedFolders = [];
            for (const folderEntry of droppedFolders) {
                const files = [];
                const traverseFileTree = (entry, path = "") =>
                    new Promise((resolve) => {
                        if (entry.isFile) {
                            entry.file((file) => {
                                file.relativePath = path + file.name;
                                files.push(file);
                                resolve();
                            });
                        } else if (entry.isDirectory) {
                            const dirReader = entry.createReader();
                            dirReader.readEntries(async (entries) => {
                                for (const ent of entries) {
                                    await traverseFileTree(
                                        ent,
                                        path + entry.name + "/"
                                    );
                                }
                                resolve();
                            });
                        }
                    });
                await traverseFileTree(folderEntry);
                // Now zip the files for this folder
                const zipObj = {};
                let folderName = "";
                for (const file of files) {
                    if (!folderName && file.relativePath) {
                        folderName = file.relativePath.split("/")[0];
                    }
                    const data = new Uint8Array(await file.arrayBuffer());
                    zipObj[file.relativePath] = data;
                }
                if (Object.keys(zipObj).length > 0) {
                    const zipped = zipSync(zipObj, { level: 6 });
                    const zipFile = new File(
                        [zipped],
                        `${folderName || "folder-upload"}.zip`,
                        { type: "application/zip" }
                    );
                    zippedFolders.push(zipFile);
                }
            }

            // Handle dropped files (not in folders)
            let filesFromDrop = [];
            if (droppedFiles.length > 0) {
                filesFromDrop = Array.from(e.dataTransfer.files).filter(
                    (f) => !f.webkitRelativePath || f.webkitRelativePath === ""
                );
            }

            // Add all zipped folders and files to selectedFiles
            setSelectedFiles((prev) => [
                ...prev,
                ...zippedFolders,
                ...filesFromDrop,
            ]);
        } else if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            setSelectedFiles((prev) => [
                ...prev,
                ...Array.from(e.dataTransfer.files),
            ]);
        }
        // Reset the input value to allow re-selection of the same file/folder
        if (fileInputRef.current) fileInputRef.current.value = "";
        if (folderInputRef.current) folderInputRef.current.value = "";
    };

    // --- Compression helpers ---
    const compressFileIfNeeded = async (file) => {
        // Only compress images larger than 1MB
        if (file.type.startsWith("image/") && file.size > 1024 * 1024) {
            try {
                const compressed = await imageCompression(file, {
                    maxSizeMB: 1,
                    maxWidthOrHeight: 1920,
                    useWebWorker: true,
                });
                return compressed;
            } catch {
                return file;
            }
        }
        return file;
    };

    // --- Upload logic ---
    const submitFileConcurrent = async () => {
        if (!selectedFiles.length) return;
        setIsUploading(true);
        const progressObj = {};
        for (const file of selectedFiles) {
            progressObj[file.name] = 0;
        }
        setUploadProgress(progressObj);

        // Compress files if needed
        const filesToUpload = [];
        for (const file of selectedFiles) {
            filesToUpload.push(await compressFileIfNeeded(file));
        }

        // Upload each file
        for (const file of filesToUpload) {
            await uploadSingleFile(file);
        }
        setIsUploading(false);
        setIsFileSubmitted(true);
    };

    const uploadSingleFile = async (file) => {
        const CHUNK_SIZE = 20 * 1024 * 1024;
        const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
        const fileId = uuidv4();
        const uploadQueue = [];
        let uploadedBytes = 0;

        for (let i = 0; i < totalChunks; i++) {
            const start = i * CHUNK_SIZE;
            const end = Math.min(start + CHUNK_SIZE, file.size);
            const chunk = file.slice(start, end);
            const chunkFormData = new FormData();
            chunkFormData.append("chunk", chunk, `${file.name}_chunk_${i}`);
            chunkFormData.append("file_id", fileId);
            chunkFormData.append("total_chunks", totalChunks);
            chunkFormData.append("file_size", file.size);

            uploadQueue.push(() =>
                api.post("/upload/chunked", chunkFormData, {
                    headers: { "Content-Type": "multipart/form-data" },
                    onUploadProgress: (progressEvent) => {
                        uploadedBytes += progressEvent.loaded;
                        setUploadProgress((prev) => ({
                            ...prev,
                            [file.name]: Math.min(
                                100,
                                ((uploadedBytes / file.size) * 100).toFixed(1)
                            ),
                        }));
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
        setUploadProgress((prev) => ({ ...prev, [file.name]: 100 }));
    };

    // --- UI ---
    return (
        <div className="bg-gray-900 text-gray-100 rounded-xl shadow-lg p-6 max-w-md w-full flex flex-col items-center">
            <div className="text-lg font-bold mb-4 flex items-center gap-2">
                <UploadCloud className="w-5 h-5 text-blue-300" />
                File Upload
            </div>
            <div
                className={`w-full flex flex-col items-center justify-center border-2 rounded-xl border-dashed transition-all duration-200
                    ${
                        dragActive
                            ? "border-blue-400 bg-gray-800"
                            : "border-gray-700 bg-gray-900"
                    }
                    py-8 mb-6 cursor-pointer`}
                onClick={handleButtonClick}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                tabIndex={0}
                role="button"
            >
                <UploadCloud
                    className={`mx-auto mb-2 w-10 h-10 ${
                        dragActive ? "text-blue-400" : "text-blue-300"
                    } transition-colors`}
                />
                <div className="text-center font-medium mb-1">
                    Drag & drop files or folders here
                </div>
                <div className="text-center text-sm text-gray-400 mb-3">
                    or click to browse
                </div>
                <div className="flex gap-2">
                    <button
                        type="button"
                        className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-500 transition-colors font-semibold flex items-center gap-2"
                        onClick={handleButtonClick}
                        onMouseEnter={(e) =>
                            e.currentTarget.classList.add("scale-105")
                        }
                        onMouseLeave={(e) =>
                            e.currentTarget.classList.remove("scale-105")
                        }
                    >
                        <UploadCloud className="w-4 h-4" />
                        Choose Files
                    </button>
                    {/* <button
                        type="button"
                        className="px-4 py-2 rounded bg-purple-600 hover:bg-purple-500 transition-colors font-semibold flex items-center gap-2"
                        onClick={handleFolderButtonClick}
                        onMouseEnter={e => e.currentTarget.classList.add("scale-105")}
                        onMouseLeave={e => e.currentTarget.classList.remove("scale-105")}
                    >
                        <Folder className="w-4 h-4" />
                        Choose Folder
                    </button> */}
                </div>
                <div className="mt-3 text-xs text-gray-500 text-center">
                    Supports large files and folders (folders will be zipped)
                    <div>Drag and drop folders for folder selection</div>
                    <div>Chossing multiple files by dropping or by clicking "Open" after selecting</div>
                    <div>PRESSING ENTER WILL NOT WORKS WITH MULTIPLE FILES</div>
                </div>
                <input
                    type="file"
                    ref={fileInputRef}
                    style={{ display: "none" }}
                    multiple
                    onChange={handleFileChange}
                />
                <input
                    type="file"
                    ref={folderInputRef}
                    style={{ display: "none" }}
                    multiple
                    // Use both attributes for best browser support
                    webkitdirectory=""
                    directory=""
                    onChange={handleFolderChange}
                />
            </div>
            {selectedFiles.length > 0 && (
                <div className="mb-4 w-full">
                    <div className="mb-2 space-y-2">
                        {selectedFiles.map((file, idx) => (
                            <div
                                key={file.name + idx}
                                className="flex items-center gap-2 bg-gray-800 p-2 rounded"
                            >
                                {file.type?.startsWith("image/") ? (
                                    <Image className="w-6 h-6 text-blue-400" />
                                ) : file.type?.startsWith("video/") ? (
                                    <Video className="w-6 h-6 text-purple-400" />
                                ) : file.name.endsWith(".zip") ? (
                                    <Folder className="w-6 h-6 text-yellow-400" />
                                ) : (
                                    <FileText className="w-6 h-6 text-gray-400" />
                                )}
                                <span className="truncate max-w-[180px]">
                                    {file.name}
                                </span>
                                <span className="ml-auto text-xs text-gray-400">
                                    {(file.size / 1024 / 1024).toFixed(2)} MB
                                </span>
                                <button
                                    type="button"
                                    className="ml-2 px-2 py-1 rounded bg-red-600 hover:bg-red-500 text-xs font-semibold"
                                    onClick={() => {
                                        setSelectedFiles((prev) =>
                                            prev.filter((_, i) => i !== idx)
                                        );
                                    }}
                                    disabled={isUploading}
                                >
                                    Remove
                                </button>
                            </div>
                        ))}
                    </div>
                    <button
                        onClick={submitFileConcurrent}
                        className="w-full px-4 py-2 mt-3 rounded bg-green-700 hover:bg-green-600 transition-colors flex items-center gap-2 font-semibold"
                        onMouseEnter={(e) =>
                            e.currentTarget.classList.add("scale-105")
                        }
                        onMouseLeave={(e) =>
                            e.currentTarget.classList.remove("scale-105")
                        }
                        disabled={isUploading}
                    >
                        <UploadCloud className="w-4 h-4" />
                        {isUploading ? "Uploading..." : "Upload"}
                    </button>
                    {Object.keys(uploadProgress).length > 0 && (
                        <div className="mt-3 space-y-1">
                            {selectedFiles.map((file, idx) => (
                                <div
                                    key={file.name + idx + "-progress"}
                                    className="flex items-center gap-2"
                                >
                                    <span className="text-xs text-gray-400 w-32 truncate">
                                        {file.name}
                                    </span>
                                    <div className="flex-1 bg-gray-700 rounded h-2 relative">
                                        <div
                                            className="absolute left-0 top-0 h-2 rounded bg-blue-500 transition-all"
                                            style={{
                                                width: `${
                                                    uploadProgress[file.name] ||
                                                    0
                                                }%`,
                                            }}
                                        />
                                    </div>
                                    <span className="text-xs text-gray-400 ml-2">
                                        {uploadProgress[file.name] || 0}%
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default FileUpload;
