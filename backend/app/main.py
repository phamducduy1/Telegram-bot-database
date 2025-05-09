import uvicorn
from fastapi import FastAPI, File, UploadFile
from telegram_bot import router, send_file_to_telegram

app = FastAPI()

app.include_router(router)

if __name__ == "__main__":
    uvicorn.run("main:app", reload=True, host="0.0.0.0", port=8000)
