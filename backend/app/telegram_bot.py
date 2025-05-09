import os

import requests
from dotenv import load_dotenv
from fastapi import APIRouter, File, UploadFile
from fastapi.responses import JSONResponse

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

        print(send_file_to_telegram(file_location))
        return JSONResponse(content={"message": "File uploaded successfully!"})
    except Exception as e:
        return JSONResponse(content={"error": str(e)}, status_code=500)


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

            print("Status Code:", response.status_code)
            print("Response JSON:", response.json())
    except Exception as e:
        raise RuntimeError(f"Failed to send file to Telegram: {e}")
