import io
import json
import os
import time
import urllib.parse

import aiofiles
import httpx
import requests
from db import r
from dotenv import load_dotenv
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse

router = APIRouter()
load_dotenv()
TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN")
CHAT_ID = os.getenv("TELEGRAM_CHAT_ID")


@router.post("/upload/chunked")
async def upload_chunked_file(
    chunk: UploadFile = File(...),
    file_id: str = Form(...),
    total_chunks: int = Form(...),
    file_size: int = Form(None),
):
    try:
        response = await send_file_to_telegram(chunk)

        document_info = response.json().get("result", {}).get("document", {})
        telegram_file_id = document_info.get("file_id")

        current_stored = r.get(file_id)
        if current_stored:
            stored_data = json.loads(current_stored)
            filename = stored_data["filename"]
            file_ids = stored_data["chunks"]
            file_size = stored_data.get("file_size", file_size)
            upload_time = stored_data.get("upload_time")
        else:
            filename = "".join(chunk.filename.split("_")[:-2])
            file_ids = []
            upload_time = int(time.time())
        chunk_id = int(chunk.filename.split("_")[-1])
        file_ids.append((telegram_file_id, chunk_id))

        file_metadata = {
            "filename": filename,
            "total_chunks": total_chunks,
            "chunks": file_ids,
            "file_size": file_size,
            "upload_time": upload_time,
        }
        r.set(file_id, json.dumps(file_metadata))

        return {"chunk_file_id": telegram_file_id}
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


@router.get("/getdb")
async def get_db_info(key: str = ""):
    if not key:
        files_information = []
        file_ids = r.keys("*")
        for file_id in file_ids:
            file_information = r.get(file_id)
            file_information = json.loads(file_information)
            filename = file_information["filename"]
            file_size = file_information["file_size"]
            upload_time = file_information["upload_time"]
            files_information.append((file_id, filename, file_size, upload_time))
        return files_information
    object_information = r.get(key)
    info = json.loads(object_information)
    return info


@router.get("/file/get")
async def get_file(file_id: str):
    # chunk_urls will return (file_url, chunk_id)
    chunk_urls = await get_file_chunks(file_id=file_id)
    file_name = json.loads(r.get(file_id))["filename"]
    chunk_urls.sort(key=lambda x: x[0])

    async def generate_file():
        async with httpx.AsyncClient() as client:
            for chunk_id, chunk_url in chunk_urls:
                async with client.stream("GET", chunk_url) as response:
                    async for chunk in response.aiter_bytes():
                        yield chunk

    encoded_filename = urllib.parse.quote(file_name)

    return StreamingResponse(
        generate_file(),
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_filename}"
        },
    )


@router.get("/file/get/chunk")
async def get_chunk(chunk_id: str):

    file_path = await get_file_from_telegram(chunk_id)
    file_url = f"https://api.telegram.org/file/bot{TELEGRAM_BOT_TOKEN}/{file_path}"
    print(file_url)
    async with httpx.AsyncClient() as client:
        head_response = await client.head(file_url)
        content_length = head_response.headers.get("content-length")

    async def generator():
        async with httpx.AsyncClient() as client:
            async with client.stream("GET", file_url, timeout=35.0) as response:
                async for chunk in response.aiter_bytes():
                    yield chunk

    headers = {"Content-Length": content_length} if content_length else {}

    return StreamingResponse(
        generator(), media_type="application/octet-stream", headers=headers
    )


@router.get("/file/get/get-chunk-info")
async def get_chunk_ids(file_id: str):
    file_data = r.get(file_id)

    if file_data is None:
        return JSONResponse(content={"error": "File not found"}, status_code=404)
    if isinstance(file_data, bytes):
        file_data.decode()
    else:
        file_data = json.loads(file_data)
        file_data["chunks"] = [tuple(chunk) for chunk in file_data["chunks"]]

    telegram_chunk_ids = file_data["chunks"]

    file_urls = []
    for telegram_chunk_id, chunk_idx in telegram_chunk_ids:
        file_urls.append({"idx": chunk_idx, "chunk_id": telegram_chunk_id})

    return file_urls


@router.get("/file/get/{file_id}")
async def get_file_by_id(file_id: str):
    try:
        file_path = await get_file_from_telegram(file_id)
        file_url = f"https://api.telegram.org/file/bot{TELEGRAM_BOT_TOKEN}/{file_path}"
        return {
            "file_id": file_id.decode() if isinstance(file_id, bytes) else file_id,
            "file_url": file_url,
        }
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


@router.post("/cleardb")
async def clear_db_info():
    try:
        for key in r.keys("*"):
            r.delete(key)
        return {"status": "success", "message": "All Redis cache cleared."}
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


async def get_file_from_telegram(file_id: str):
    try:
        url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/getFile"
        response = requests.get(
            url,
            params={
                "file_id": file_id.decode() if isinstance(file_id, bytes) else file_id
            },
        )
        result = response.json().get("result", {})
        file_path = result.get("file_path")
        if not file_path:
            return JSONResponse(
                content={"error": "File path not found in Telegram response"},
                status_code=404,
            )
        return file_path
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


async def get_file_chunks(file_id: str):
    file_data = r.get(file_id)

    if file_data is None:
        return JSONResponse(content={"error": "File not found"}, status_code=404)
    if isinstance(file_data, bytes):
        file_data.decode()
    else:
        file_data = json.loads(file_data)
        file_data["chunks"] = [tuple(chunk) for chunk in file_data["chunks"]]

    telegram_chunk_ids = file_data["chunks"]

    # Fetch all file downloading URLs
    file_urls = []
    for telegram_chunk_id, chunk_id in telegram_chunk_ids:
        file_path = await get_file_from_telegram(telegram_chunk_id)
        file_url = f"https://api.telegram.org/file/bot{TELEGRAM_BOT_TOKEN}/{file_path}"
        file_urls.append((chunk_id, file_url))

    return file_urls


async def send_file_to_telegram(chunk: UploadFile = File(...)):
    chunk_bytes = await chunk.read()
    filename = chunk.filename or "chunk"
    if not TELEGRAM_BOT_TOKEN or not CHAT_ID:
        raise ValueError("Missing elements")
    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendDocument"

    try:
        files = {"document": (filename, io.BytesIO(chunk_bytes))}
        data = {"chat_id": CHAT_ID}
        timeout = httpx.Timeout(connect=5.0, read=20.0, write=35.0, pool=5.0)

        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(url, data=data, files=files)

        return response
    except httpx.TimeoutException as e:
        raise RuntimeError("Timeout:", e)
    except Exception as e:
        raise RuntimeError(f"Failed to send file to Telegram: {e}")
