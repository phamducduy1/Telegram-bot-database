import React, { useEffect, useState } from "react";
import { api } from "../../services/api";

const FileRetrieve = () => {
    const [files, setFiles] = useState(null);

    useEffect(() => {
        console.log("UseEffect");
        const storedFiles = sessionStorage.getItem("files");
        if (!storedFiles) {
            retrieveFile();
        } else {
            if(!files){
                const fileMap = new Map(JSON.parse(storedFiles));
                setFiles(fileMap);
            }
        }
    }, [files]);

    const retrieveFile = async () => {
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

    const downloadFile = async (fileId) => {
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

    const downloadFileConcurrent = async (fileId) => {};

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

                <button onClick={() => retrieveFile()}>Retrieve File</button>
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
                            <div
                                key={idx}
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
                                    downloadFile(id);
                                }}
                            >
                                {name}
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
