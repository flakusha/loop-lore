# Windows PowerShell launcher for loop-lore (server). Tracked launcher, not user config.
# Requires Bun on PATH: https://bun.sh
# Usage:  .\scripts\start.ps1 [-Tui]

param(
  [switch]$Tui
)

$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $root

if (-not $env:NODE_ENV) { $env:NODE_ENV = "development" }

if (-not (Test-Path "node_modules")) {
  Write-Host "[loop-lore] node_modules missing - running bun install..."
  & bun install
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[loop-lore] bun install failed."
    exit $LASTEXITCODE
  }
}

$script = if ($Tui) { "tui" } else { "start" }
Write-Host "[loop-lore] Starting $script (NODE_ENV=$env:NODE_ENV)..."
& bun run $script
$rc = $LASTEXITCODE

if ($rc -ne 0) {
  Write-Host ""
  Write-Host "[loop-lore] Process exited with code $rc."
  Write-Host "[loop-lore] If you saw EADDRINUSE / 'address in use', another process"
  Write-Host "[loop-lore] is already listening on the configured port. Stop it or set"
  Write-Host "[loop-lore] PORT= in .env, then re-run this script."
}

exit $rc
