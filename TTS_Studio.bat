@echo off
title Local TTS Studio (ZipVoice)
set PYTHONUTF8=1
cd /d "%~dp0app"
echo Starting TTS Studio at http://127.0.0.1:8488 ...
echo A browser window will open automatically. Keep this window open while using.
echo Log: "%~dp0app\server.log"
python tts_server.py >> "%~dp0app\server.log" 2>&1
echo.
echo [!] Server exited unexpectedly. See app\server.log, then press any key to close.
pause
