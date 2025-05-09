import React, { useEffect, useRef, useState } from "react";
import { api, API_URL } from "../../services/api";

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
        console.log(API_URL)
        if (!selectedFile) return;
        const formData = new FormData();
        formData.append("file", selectedFile);
        api.post("/upload", formData, {
            headers: {
            "Content-Type": "multipart/form-data",
            },
        })
        .then(response => {
            console.log("File uploaded successfully:", response.data);
        })
        .catch(error => {
            console.error("File upload failed:", error);
        });
    }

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
                    {selectedFile.type.startsWith("image/") ? (
                        <>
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
                            {isZoomed && (
                                <div
                                    onClick={handleZoomClose}
                                    style={{
                                        position: "fixed",
                                        top: 0,
                                        left: 0,
                                        width: "100vw",
                                        height: "100vh",
                                        background: "rgba(0,0,0,0.8)",
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        zIndex: 9999,
                                        cursor: "zoom-out",
                                    }}
                                >
                                    <img
                                        src={URL.createObjectURL(selectedFile)}
                                        alt="zoomed"
                                        style={{
                                            maxWidth: "90vw",
                                            maxHeight: "90vh",
                                            boxShadow:
                                                "0 4px 32px rgba(0,0,0,0.5)",
                                        }}
                                    />
                                </div>
                            )}
                        </>
                    ) : (
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                marginBottom: 8,
                            }}
                        >
                            <span
                                role="img"
                                aria-label="file"
                                style={{ fontSize: 24, marginRight: 8 }}
                            >
                                📄
                            </span>
                            <span>{selectedFile.name}</span>
                        </div>
                    )}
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
