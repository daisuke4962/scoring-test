@echo off
REM Online-mode prototype: starts the server and a Cloudflare quick tunnel.
REM Close this window (or press Ctrl+C) to stop both.
cd /d "%~dp0"
if not exist "out\sync-clip.mp4" (
  echo Making the sync clip...
  node make-clip.mjs || goto :fail
)
start "" /b cmd /c "timeout /t 2 >nul & start "" http://localhost:8790/host"
node server.mjs --tunnel
goto :eof
:fail
pause
