import React, { useEffect, useRef, useState } from "react";
import { api, API_URL } from "../../services/api";
import { v4 as uuidv4 } from "uuid";

const FileUpload = ({ onFileSelect }) => {
    const fileInputRef = useRef(null);
    const [selectedFile, setSelectedFile] = useState(null);
    const [isZoomed, setIsZoomed] = useState(false);

    useEffect(() => {
        console.log("selected file:", selectedFile);
    }, [selectedFile]);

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
            chunkFormData.append("chunk", chunk, `${selectedFile.name}_chunk_${i}`);
            chunkFormData.append("file_id", fileId);
            chunkFormData.append("total_chunks", totalChunks);
            
            // Send each chunk asynchronously
            await api.post("/upload/chunked", chunkFormData, {
                headers: {
                    "Content-Type": "multipart/form-data",
                },
            })
            .then((response) => {
                console.log("File uploaded successfully:", response.data);
            })
            .catch((error) => {
                console.error("File uploaded failed:", error);
                console.log(chunkFormData);
            });

        }
        // api.post("/upload", formData, {
        //     headers: {
        //         "Content-Type": "multipart/form-data",
        //     },
        // })
        //     .then((response) => {
        //         console.log("File uploaded successfully:", response.data);
        //     })
        //     .catch((error) => {
        //         console.error("File upload failed:", error);
        //     });
    };

    return (
        <div
            style={{
                padding: "1rem",
                border: "1px solid #ccc",
                borderRadius: 4,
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
                    <button
                        onClick={submitFile}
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
