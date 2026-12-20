@echo off
title Cover Crush setup
cd /d "%~dp0"

set NEED_RESTART=
where node >nul 2>nul || (
  echo Installing Node.js...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  set NEED_RESTART=1
)
where cloudflared >nul 2>nul || (
  echo Installing cloudflared...
  winget install -e --id Cloudflare.cloudflared --accept-source-agreements --accept-package-agreements
  set NEED_RESTART=1
)
if defined NEED_RESTART (
  echo.
  echo Installed the tools. Close this window and double-click start-cover-crush.bat again.
  pause
  exit /b
)

if not exist .env if exist .env.txt ren .env.txt .env
if not exist .env copy .env.example .env >nul
findstr /r /c:"^DISCORD_CLIENT_SECRET=.." .env >nul || (
  echo.
  echo The .env file is missing your Discord Client Secret. Opening it in Notepad...
  notepad .env
  echo Save it, then run this file again.
  pause
  exit /b
)

if not exist node_modules (
  echo Installing project packages, this takes a minute...
  call npm install
)

start "Cover Crush - game server" cmd /k npm run dev
timeout /t 4 >nul
start "Cover Crush - tunnel (copy the trycloudflare.com link)" cmd /k cloudflared tunnel --url http://localhost:5173
echo.
echo Both windows are running. Keep them open while you play.
echo Copy the https://....trycloudflare.com link from the tunnel window.
pause
