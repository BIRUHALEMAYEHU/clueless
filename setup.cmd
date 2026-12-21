@echo off
rem One-time setup on a new Windows computer. Everything stays in this folder.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing. Install the LTS version from https://nodejs.org and run this again.
  pause
  exit /b 1
)
echo Installing the app...
call npm install --no-fund --no-audit || goto failed
node node_modules\electron\install.js || goto failed
if not exist bin mkdir bin
if not exist bin\cloudflared.exe (
  echo Downloading cloudflared...
  curl -fL --retry 3 -o bin\cloudflared.tmp https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe || goto failed
  move /y bin\cloudflared.tmp bin\cloudflared.exe >nul || goto failed
)
if not exist context mkdir context
if not exist .env copy .env.example .env >nul
echo.
echo Done. Paste your Groq key into the .env file, then double-click start.cmd
if not defined NO_PAUSE pause
exit /b 0
:failed
echo.
echo Setup failed. Check the internet connection and run this again.
if not defined NO_PAUSE pause
exit /b 1
