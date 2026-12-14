@echo off
rem Sonora for Windows — starts the backend and opens an app-mode Edge window.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is required: https://nodejs.org & pause & exit /b 1)
start "Sonora server" /min cmd /c "node --openssl-legacy-provider server.js"
timeout /t 2 /nobreak >nul
start msedge --app=http://localhost:8569 --window-size=1280,820
