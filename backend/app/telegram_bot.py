import io
import json
import os
import time

import aiofiles
import httpx
import requests
from db import r
from dotenv import load_dotenv
from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from file_chunking import chunk_file

router = APIRouter()
load_dotenv()
TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN")
CHAT_ID = os.getenv("TELEGRAM_CHAT_ID")


@router.post("/upload/")
async def upload_file(file: UploadFile = File(...)):
    try:

        temp_dir = os.path.join(os.path.dirname(__file__), "temp")
        os.makedirs(temp_dir, exist_ok=True)
        file_location = f"{temp_dir}/{file.filename}"
        with open(file_location, "wb") as f:
            f.write(await file.read())

        chunk_index = 0
        chunk_file_ids = []
        for chunk in chunk_file(file_location):
            chunk_file_path = f"{file_location}_chunk_{chunk_index}"
            with open(chunk_file_path, "wb") as chunk_f:
                chunk_f.write(chunk)

            response = await send_file_to_telegram(chunk_file_path)
            try:
                os.remove(chunk_file_path)
            except Exception:
                pass

            document_info = response.json().get("result", {}).get("document", {})
            file_id = document_info.get("file_id")
            chunk_file_ids.append(file_id)
            chunk_index += 1

        file_chunks_string = json.dumps(chunk_file_ids)
        r.set(file.filename, file_chunks_string)

        try:
            os.remove(file_location)
        except Exception:
            pass

        return {"file_name": file.filename, "chunk_file_ids": chunk_file_ids}
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


@router.post("/upload/chunked")
async def upload_chunked_file(
    chunk: UploadFile = File(...),
    file_id: str = Form(...),
    total_chunks: int = Form(...),
):
    try:
        response = await send_file_to_telegram(chunk)

        document_info = response.json().get("result", {}).get("document", {})
        telegram_file_id = document_info.get("file_id")

        # Store [filename, [file_id_1, ...]] in Redis
        current_stored = r.get(file_id)
        if current_stored:
            stored_data = json.loads(current_stored)
            filename = stored_data[0]
            file_ids = stored_data[1]
        else:
            filename = "".join(chunk.filename.split("_")[:-2])
            file_ids = []
        file_ids.append(telegram_file_id)
        r.set(file_id, json.dumps([filename, file_ids]))

        return {"chunk_file_id": telegram_file_id}
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


@router.post("/delete/{file_name}")
async def delete_file_from_server(file_name: str):
    if not file_name:
        return "File not found in the server"

    temp_dir = os.path.join(os.path.dirname(__file__), "..", "temp")
    print(temp_dir)
    file_path = f"{temp_dir}/{file_name}"

    if not os.path.exists(file_path):
        return JSONResponse(content={"error": "File not found"}, status_code=404)

    try:
        os.remove(file_path)
        return f"removed file -- {file_name} -- success."
    except Exception:
        return Exception


@router.get("/getdb")
async def get_db_info(key: str = ""):
    if not key:
        keys = r.keys("*")

        return keys
    object_information = r.get(key)
    info = json.loads(object_information)
    return info


@router.post("/cleardb")
async def clear_db_info():
    try:
        for key in r.keys("*"):
            r.delete(key)
        return {"status": "success", "message": "All Redis cache cleared."}
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


@router.get("/file/get")
async def get_file(file_name: str):
    start_time = time.time()
    chunk_urls = await get_file_chunks(file_name=file_name)
    for chunk_url in chunk_urls:
        print(chunk_url)

    async def generate_file():
        async with httpx.AsyncClient() as client:
            for chunk_url in chunk_urls:
                async with client.stream("GET", chunk_url) as response:
                    async for chunk in response.aiter_bytes():
                        yield chunk

    elapse_time = time.time() - start_time
    return StreamingResponse(
        generate_file(),
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename={file_name}"},
    )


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


async def get_file_chunks(file_name: str):
    file_ids = r.get(file_name)

    if file_ids is None:
        return JSONResponse(content={"error": "File not found"}, status_code=404)
    if isinstance(file_ids, bytes):
        file_ids.decode()
    else:
        file_ids = json.loads(file_ids)

    # Fetch all file downloading URLs
    file_urls = []
    for file_id in file_ids:
        file_path = await get_file_from_telegram(file_id)
        print(file_path)
        file_url = f"https://api.telegram.org/file/bot{TELEGRAM_BOT_TOKEN}/{file_path}"
        file_urls.append(file_url)

    return file_urls


# async def send_file_to_telegram(file_path: str):
#     if not TELEGRAM_BOT_TOKEN or not CHAT_ID:
#         raise ValueError("Missing elements")

#     url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendDocument"
#     try:
#         with open(file_path, "rb") as file:
#             files = {"document": file}
#             data = {"chat_id": CHAT_ID}

#             async with httpx.AsyncClient() as client:
#                 response = await client.post(url, data=data, files=files)

#             return response
#     except Exception as e:
#         raise RuntimeError(f"Failed to send file to Telegram: {e}")


async def send_file_to_telegram(chunk: UploadFile = File(...)):
    chunk_bytes = await chunk.read()
    filename = chunk.filename or "chunk"
    if not TELEGRAM_BOT_TOKEN or not CHAT_ID:
        raise ValueError("Missing elements")
    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendDocument"
    try:
        files = {"document": (filename, io.BytesIO(chunk_bytes))}
        data = {"chat_id": CHAT_ID}

        async with httpx.AsyncClient() as client:
            response = await client.post(url, data=data, files=files)

        return response
    except Exception as e:
        raise RuntimeError(f"Failed to send file to Telegram: {e}")
