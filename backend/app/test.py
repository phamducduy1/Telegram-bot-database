import asyncio
import json
import os

import aiofiles
import httpx
import requests
from db import r
from dotenv import load_dotenv
from fastapi import APIRouter, File, UploadFile
from fastapi.responses import FileResponse, JSONResponse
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

            response = send_file_to_telegram(chunk_file_path)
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


@router.get("/getdb")
async def get_db_info():
    keys = r.keys("*")

    return keys


@router.get("/file/get")
async def get_file(file_name: str):
    try:
        file_ids = r.get(file_name)

        if file_ids is None:
            return JSONResponse(content={"error": "File not found"}, status_code=404)
        if isinstance(file_ids, bytes):
            file_ids.decode()
        else:
            file_ids = json.loads(file_ids)

        # Fetch all file downloading URLs
        file_urls = []
        download_tasks = []
        for file_id in file_ids:
            tg_file_path = get_file_from_telegram(file_id)
            file_url = (
                f"https://api.telegram.org/file/bot{TELEGRAM_BOT_TOKEN}/{tg_file_path}"
            )
            file_urls.append(file_url)
            download_tasks.append(
                download_file_from_telegram(
                    file_url=file_url, file_destination=f"temp/{file_name}"
                )
            )

        await asyncio.gather(*download_tasks)

        return FileResponse(
            path=f"temp/{file_name}",
            filename=file_name,
            media_type="application/octet-stream",
        )
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


@router.get("/file/get/{file_id}")
async def get_file_by_id(file_id: str):
    try:
        file_path = get_file_from_telegram(file_id)
        file_url = f"https://api.telegram.org/file/bot{TELEGRAM_BOT_TOKEN}/{file_path}"
        return {
            "file_id": file_id.decode() if isinstance(file_id, bytes) else file_id,
            "file_url": file_url,
        }
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


def get_file_from_telegram(file_id: str):
    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/getFile"
    response = requests.get(
        url,
        params={"file_id": file_id.decode() if isinstance(file_id, bytes) else file_id},
    )
    result = response.json().get("result", {})
    file_path = result.get("file_path")
    if not file_path:
        return JSONResponse(
            content={"error": "File path not found in Telegram response"},
            status_code=404,
        )
    return file_path


async def download_file_from_telegram(
    file_url: str, file_destination: str, chunk_size: int = 8192
):
    async with httpx.AsyncClient() as client:
        async with client.stream("GET", file_url) as response:
            response.raise_for_status()
            async with aiofiles.open(file_destination, "ab") as f:
                async for chunk in response.aiter_bytes(chunk_size):
                    if chunk:
                        await f.write(chunk)


def send_file_to_telegram(file_path: str):
    if not TELEGRAM_BOT_TOKEN or not CHAT_ID:
        raise ValueError("Missing elements")

    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendDocument"
    data = {"chat_id": CHAT_ID}
    try:
        with open(file_path, "rb") as file:
            files = {"document": file}
            data = {"chat_id": CHAT_ID}

            response = requests.post(url, data=data, files=files)

            return response
    except Exception as e:
        raise RuntimeError(f"Failed to send file to Telegram: {e}")
