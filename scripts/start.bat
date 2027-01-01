@echo off
setlocal

rem Windows launcher for loop-lore (server). Tracked launcher, not user config.
rem Requires Bun on PATH: https://bun.sh

set "ROOT=%~dp0.."
cd /d "%ROOT%"

if not defined NODE_ENV set "NODE_ENV=development"

if not exist "node_modules" (
  echo [loop-lore] node_modules missing - running "bun install"...
  call bun install
  if errorlevel 1 (
    echo [loop-lore] bun install failed.
    exit /b 1
  )
)

echo [loop-lore] Starting server (NODE_ENV=%NODE_ENV%)...
call bun run start
set "RC=%ERRORLEVEL%"

if not "%RC%"=="0" (
  echo.
  echo [loop-lore] Server exited with code %RC%.
  echo [loop-lore] If you saw EADDRINUSE / "address in use", another process
  echo [loop-lore] is already listening on the configured port. Stop it or set
  echo [loop-lore] PORT= in .env, then re-run this script.
)

exit /b %RC%
