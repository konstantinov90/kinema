@echo off
setlocal
pushd "%~dp0" || exit /b 1
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 24 LTS and restart this window.
  pause
  exit /b 1
)
where ffmpeg.exe >nul 2>&1 || echo FFmpeg missing. Install Gyan.FFmpeg for MKV playback.
where ffprobe.exe >nul 2>&1 || echo FFprobe missing. Install Gyan.FFmpeg for MKV and WebM.
node.exe server.mjs %*
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
