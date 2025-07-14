import os


# 20MB chunk
def chunk_file(file_path, chunk_size=1024 * 1024 * 20):
    with open(file_path, "rb") as f:
        while True:
            chunk = f.read(chunk_size)
            if not chunk:
                break
            yield chunk
