@echo off
rem ============================================================
rem  Download model files for Local TTS Studio (total ~390MB)
rem  Optional mirror for slow connections, e.g.:
rem      set MIRROR=https://gh-proxy.com/
rem ============================================================
setlocal
set MIRROR=
set TTSBASE=https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models
set ASRBASE=https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models
set VOCBASE=https://github.com/k2-fsa/sherpa-onnx/releases/download/vocoder-models
set ZVDIR=%~dp0zipvoice\sherpa-onnx-zipvoice-distill-int8-zh-en-emilia
set ASRDIR=%~dp0asr\sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17
cd /d "%~dp0"

if exist "%ZVDIR%\decoder.int8.onnx" goto voc
echo [1/3] Downloading ZipVoice distill INT8 model (104MB) ...
curl -L -m 1800 -o zv.tar.bz2 "%MIRROR%%TTSBASE%/sherpa-onnx-zipvoice-distill-int8-zh-en-emilia.tar.bz2" || goto fail
tar xjf zv.tar.bz2 && del zv.tar.bz2
:voc
if exist "%ZVDIR%\vocos_24khz.onnx" goto asr
echo [2/3] Downloading vocoder vocos_24khz.onnx (52MB) ...
curl -L -m 1800 -o "%ZVDIR%\vocos_24khz.onnx" "%MIRROR%%VOCBASE%/vocos_24khz.onnx" || goto fail
:asr
if exist "%ASRDIR%\model.int8.onnx" goto done
echo [3/3] Downloading SenseVoice ASR model (230MB, for auto transcription) ...
curl -L -m 3600 -o asr.tar.bz2 "%MIRROR%%ASRBASE%/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2" || goto fail
tar xjf asr.tar.bz2 && del asr.tar.bz2
:done
echo.
echo All models ready. Run TTS_Studio.bat to start.
pause
exit /b 0
:fail
echo.
echo [X] Download failed. Retry or set MIRROR at the top of this file.
pause
exit /b 1
