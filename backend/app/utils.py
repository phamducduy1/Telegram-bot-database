def validate_file_type(file_name: str) -> bool:
    allowed_extensions = {"png", "jpg", "jpeg", "gif", "pdf", "docx"}
    return (
        "." in file_name and file_name.rsplit(".", 1)[1].lower() in allowed_extensions
    )


def save_file(file) -> str:
    file_location = f"uploads/{file.filename}"
    with open(file_location, "wb") as buffer:
        buffer.write(file.file.read())
    return file_location


def create_upload_directory():
    import os

    if not os.path.exists("uploads"):
        os.makedirs("uploads")
