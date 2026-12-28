<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Installation

## Prerequisites

- [Bun](https://bun.sh) v1.0+
- Git
- SQLite3 (local dev)
- Optional system tools: `pdftotext` and `pdftoppm` (poppler) plus `tesseract` for PDF/RAG
  uploads and scanned-PDF OCR; `ast-grep` for AST/harness features; `python3` for the local
  Python 3 capability probe and script bridge; `blender` (4.5.15) for the local Blender
  capability probe and mesh stages. PDF/OCR uploads fail closed with HTTP 422 when their
  binaries are missing (the error names the package to install).

| OS | PDF / OCR packages | Python 3 | Blender 4.5.15 |
|---|---|---|---|
| Linux (apt) | `sudo apt install poppler-utils tesseract-ocr` | `sudo apt install python3` | Install from blender.org and put `blender` on `PATH`. |
| Linux (dnf) | `sudo dnf install poppler-utils tesseract` | `sudo dnf install python3` | Install from blender.org and put `blender` on `PATH`. |
| macOS (Homebrew) | `brew install poppler tesseract` | `brew install python` | Install from blender.org and put `blender` on `PATH`. |
| Windows | Install Poppler for Windows (`pdftotext.exe`, `pdftoppm.exe`) and Tesseract (`tesseract.exe`), then add their `bin` directories to `PATH`. | Install Python 3 from python.org and add its install directory to `PATH`. | Install from blender.org and put `blender.exe` on `PATH`. |

## Quick Start

### macOS / Linux

Server at `http://localhost:3000`

```bash
git clone <repository-url>
cd loop-lore
bun install
bun run db:migrate
bun run dev
```

### Windows

TUI requires Windows Terminal or WSL. PowerShell/CMD unsupported.

```powershell
git clone <repository-url>
cd loop-lore
bun install
bun run db:migrate
bun run dev
```

**Windows launchers:** `scripts/start.bat` (double-click) and `scripts/start.ps1`
(`.\scripts\start.ps1`, add `-Tui` for the TUI) set `NODE_ENV`, run
`bun install` if `node_modules` is missing, and start the server. They print a
hint when the configured port is already in use.

**Windows considerations:** OpenSSL needed for TLS cert auto-gen. Binary paths (`llama-server.exe`, `sd-server.exe`) must be in system PATH for auto-start features.

## `lolo` on PATH

`bun install` does not link this checkout's own `bin` entries. To make `lolo`
invocable as a bare command:

```bash
bun run setup:lolo
lolo --help
```

On macOS/Linux this creates `~/.local/bin/lolo` as a symlink to `bin/lolo.ts`.
Re-running the command reports an already-correct link instead of duplicating
it; if a different file or link owns that path, it prints the exact manual
command and leaves the existing path alone.

Windows resolves `%USERPROFILE%\.local\bin` and prints the exact PowerShell
command instead of silently no-oping (symlink creation needs Developer Mode or
an elevated shell). Add that directory to PATH if it is not there already.
Without a link, `bun run lolo` works on every platform.

The link points into the checkout, so it follows that checkout's git HEAD:
switching branches or pulling code changes the `lolo` you run. Re-run the step
after moving or replacing the checkout; use a pinned installed package when a
version-stable command matters more than following your working tree.

## Build scenarios

Build loop-lore from source; companion servers are separate local installs.
`vendor/` is local-only opt-in: it holds a pinned source checkout or the final
binaries, never a CMake build tree. No CI/CD, bundling, or package-script
changes are part of these scenarios.

`bun run vendor:sync` is the default provisioning step: when the manifest
requests prebuilt binaries it selects the pin for this host's OS/arch (and
optional backend), then downloads and unpacks only that archive with no source
build; otherwise it clones the pinned source. The manifest declares one
`[[vendor.<name>.built]]` entry per pin, each with its own URL and SHA-256.
`bun run vendor:sync -- --backend <cpu|vulkan|cuda|metal>` forces an exact
backend match when several pins share an OS/arch; an unpinned host is refused
before any download. Either way `vendor/<name>` ends up holding source or final
binaries; for a source checkout, `bun run vendor:build` is optional. Building
from source in `/tmp` (OS temp dir on Windows) is the RECOMMENDED path for
maximum optimization, the newest version, or when no prebuilt binary is available.

`llama-swap` carries verified v278 prebuilt pins for darwin/x64, darwin/arm64,
freebsd/x64, linux/x64, linux/arm64 and win32/x64 — a Go proxy binary, no shared
libraries to stage. v278 publishes no CUDA/Vulkan assets, so those pins carry no
backend. Sync reports the repo-relative installed path (for example
`vendor/llama-swap/bin/llama-swap.exe` on Windows); the same value is the
`binaryPath` field in `--json` output. No CMake/source-build stage applies to the
proxy — the `/tmp` build flow above is for llama.cpp/CMake companions only.
Resolve `llama-swap` via PATH or runtime `binaryPath` as with the other servers;
`binaryPath` stays the explicit override, not a new config field. A standalone
`bun run vendor:sync` prints the installed path for you to copy into config by
hand; `bun run init --with-vendor` records the sync-reported llama-swap path in
the existing `generation.autoStart.llamaSwap.binaryPath` when it promotes the
config, and never overwrites a value you set yourself.

### macOS

Install Bun v1.0+ and Git; source builds also need Xcode Command Line Tools
(`xcode-select --install`) and CMake (`brew install cmake`). From the repo root:

```bash
bun install
bun run db:migrate
bun run dev
```

`bun run build` produces the production build (`build:frontend`, `build:server`,
then the optional Rust native cdylib and eGUI/WASM stages). Those native stages
warn and skip without `cargo`/`wasm-bindgen`; the app runs on the pure-TS
fallback in `src/native/fallback/`. `bun run doctor` reports setup state without
a running server.

Companion `llama-server` — ordinary upstream `https://github.com/ggml-org/llama.cpp`
is the default source. Clone it locally (or use a pinned checkout under
`vendor/<name>` for `bun run vendor:build`), then build OUT OF TREE in a platform
temp dir and stage the install there too:

```bash
src="$PWD/vendor/llama-cpp"          # or your local upstream clone
build="$(mktemp -d)/build"           # temp dir — never inside vendor/
stage="$(mktemp -d)/install"         # install staging, also in temp
cmake -S "$src" -B "$build" \
  -DGGML_METAL=ON -DBUILD_SHARED_LIBS=ON -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="$stage" \
  -DCMAKE_INSTALL_RPATH='@loader_path:@loader_path/../lib64'
cmake --build "$build" --config Release -j
cmake --install "$build"
# Copy only stage/bin/ and stage/lib64/ into vendor/<name>/bin/ and vendor/<name>/lib64/;
# launch: vendor/<name>/bin/llama-server
```

`vendor:build` uses Metal by default on macOS. Prebuilt selection uses the
same default when several pins share an OS/arch (darwin → metal, elsewhere →
vulkan); a lone pin or an explicit `--backend` wins over it. Linkage differs by OS:

| OS      | Default backend | Installed-binary linkage                  |
| ------- | --------------- | ----------------------------------------- |
| Linux   | Vulkan          | `$ORIGIN:$ORIGIN/../lib64`                |
| macOS   | Metal           | `@loader_path:@loader_path/../lib64`      |
| Windows | Vulkan          | DLLs beside `llama-server.exe` (no RPATH) |

### Windows

Install Bun v1.0+ for Windows and Git for Windows. Source builds also need CMake
and the Visual Studio C++ Build Tools ("Desktop development with C++" workload);
loop-lore's TLS certificate auto-generation needs OpenSSL (`openssl.exe` on PATH).
From the repo root in PowerShell:

```powershell
bun install
bun run db:migrate
bun run dev
```

`bun run build` produces the production build (frontend + server, then the
optional Rust native DLL and eGUI/WASM stages); without `cargo`/`wasm-bindgen`
those stages warn and skip and the app runs on the pure-TS fallback in
`src/native/fallback/`. `bun run doctor` reports setup state without a running
server.

Launchers: double-click `scripts\start.bat`, or run `.\scripts\start.ps1`
(add `-Tui` for the TUI). Both set `NODE_ENV`, run `bun install` when
`node_modules` is missing, and start the server. The TUI needs Windows Terminal
or WSL — plain PowerShell/CMD lacks mouse and resize support.

Companion `llama-server.exe` — upstream `ggml-org/llama.cpp` is the default
source. `vendor:build` defaults to Vulkan on Windows (Vulkan SDK required; omit
`-DGGML_VULKAN=ON` for a CPU build). Build out of tree in the OS temp dir and
stage the install there too:

```powershell
$src = "$PWD\vendor\llama-cpp"                # or your local upstream clone
$build = Join-Path $env:TEMP 'llama-build'    # never inside vendor/
$stage = Join-Path $env:TEMP 'llama-install'
cmake -S $src -B $build -DGGML_VULKAN=ON -DBUILD_SHARED_LIBS=ON -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=$stage
cmake --build $build --config Release
cmake --install $build --config Release
# Copy $stage\bin\* (EXE + DLLs) into vendor\llama-cpp\bin\:
# DLLs beside llama-server.exe; the build tree stays in temp.
```

Only `bin/` plus required `lib64/` are copied into `vendor/<name>`; no build
tree is stored there.

loop-lore resolves the installed server by PATH name `llama-server` or
`llama-server-vk` (with `.exe` on Windows), or by an explicit `binaryPath`
override passed to `findBinary` in `src/services/external-server-utils.ts`;
the override wins over PATH. `vendor:sync` prints the installed repo-relative
path as `binaryPath` (also in `--json`); copy it into config `binaryPath` to run
that exact binary, for example `vendor/llama-cpp/bin/llama-server.exe` — a
standalone `bun run vendor:sync` only prints the path, so the copy is manual.
`bun run init --with-vendor` records the sync-reported llama-swap path itself
in the existing `generation.autoStart.llamaSwap.binaryPath` when it promotes the
config, and never overwrites a value you set yourself. The sync-time backend
choice is `--backend`, not another config field, then run `bun run doctor`. With no resolvable binary, auto-start is skipped with a
warning that links back to [Build scenarios](#build-scenarios); the rest of
the app still runs.

Optional `llama.cpp.atomic` variant — commented, NOT the default build path:

```text
# [INFERENCE] Local research describes the AtomicBot fork as upstream llama.cpp
# plus TurboQuant and other patches; its patch set is not verified here.
# git clone https://github.com/AtomicBot-ai/llama.cpp   # into a local source dir
# macOS:   cmake -S <src> -B <tmp>/build -DGGML_METAL=ON -DCMAKE_INSTALL_PREFIX=<tmp>/stage -DCMAKE_INSTALL_RPATH='@loader_path:@loader_path/../lib64'
# Linux:   cmake -S <src> -B <tmp>/build -DGGML_VULKAN=ON -DCMAKE_INSTALL_PREFIX=<tmp>/stage -DCMAKE_INSTALL_RPATH='$ORIGIN:$ORIGIN/../lib64'
# Windows: cmake -S <src> -B <tmp>\build -DGGML_VULKAN=ON -DCMAKE_INSTALL_PREFIX=<tmp>\stage
```

`vendor.manifest.toml` currently pins that fork as an opt-in local source pin;
loop-lore never spawns vendored sources — build and resolve the binary yourself
as above.

If `llama-server`, `sd-server`, `honkbox` or `llama-swap` cannot be resolved,
build or install them following the scenario above or their own project docs,
put the executables on PATH or set an explicit `binaryPath`, then run
`bun run doctor` to recheck.

## Scripts

| Command                | Description                        |
| ---------------------- | ---------------------------------- |
| `bun run dev`          | Start dev server (hot reload)      |
| `bun run start`        | Start production server            |
| `bun run tui`          | Start TUI interface                |
| `bun run setup:lolo`   | Link `lolo` into the user bin dir  |
| `bun run build`        | Build static assets for production |
| `bun run db:migrate`   | Run pending migrations             |
| `bun run init`         | Promote first-boot config without starting the server |
| `bun run vendor:sync`  | Sync pinned vendor sources or prebuilt binaries into `vendor/` |
| `bun run vendor:sync -- --backend <cpu\|vulkan\|cuda\|metal>` | Force an exact backend pin when several exist |
| `bun run lint`         | Run ESLint                         |
| `bun run format`       | Check formatting with dprint (`format:fix` to write) |
| `bun run docs:dev`     | Start documentation dev server     |
| `bun run docs:build`   | Build documentation for production |
| `bun run docs:preview` | Preview built documentation        |
| `bun run mermaid:lint` | Validate mermaid diagram blocks in docs |

## Environment

Create `.env` in root:

```
DB_TYPE=sqlite
PORT=3000
HOST=localhost
ENABLE_TUI=true
ENABLE_ASSISTANT=true
DOCS_ENABLED=true
```

Runtime state (SQLite database, uploads, TLS certs) lives outside the repo, under
the XDG state dir — one directory per instance. The database path is chosen by
environment variables, not config keys — put them in `.env` (or the shell):

- `LOOP_LORE_DB_PATH` — absolute path of the SQLite file; wins over the per-instance default.
- `LOOP_LORE_STATE_DIR` — the state root; wins over `$XDG_STATE_HOME/loop-lore`.
- `XDG_STATE_HOME` — XDG base directory; `loop-lore` is appended to it.

`config.db.sqliteFilename` is ignored at runtime: the server resolves the database
path from `LOOP_LORE_DB_PATH` or the per-instance state dir. See
[state and instances](./state-and-instances.md).

## Docker

Container image at repo-root `Dockerfile` (multi-stage); full stack (Caddy TLS + app; SQLite on the `app_data` volume) in `deploy/docker-compose.yml`. See [`spec/build-deploy.md`](../spec/build-deploy.md).

```bash
docker build -t loop-lore:latest .
```

## First boot

A fresh clone with no env vars boots directly: when `NODE_ENV` is unset
(prod-like) and no config file exists, the server generates PII secrets
(`nsfw.piiSecret`, `nsfw.reporterHashSecret`,
`observability.telemetry.piiSecret`) into gitignored `config.local.yaml`
(chmod 0600) instead of failing. Deleting that file restores fresh-clone
behavior. Remaining setup (providers, encryption, model roles, TLS) is
reported machine-readably at `GET /api/v1/setup/state` (admin-gated).

Chat readiness (the `provider.health` and `model.roles` checks) requires a
catalog entry of kind `llm`: a honkbox instance whose `/v1/models` catalog
only lists non-LLM kinds (sd, vae, lora, …) passes raw connectivity but
fails these checks with a "no LLM-capable entry (kind llm)" hint.

Without booting the server, `bun run init` runs the same promotion writer and
prints the path of the generated `config.local.yaml`. Like first boot, it
refuses when any config file already exists; `bun run init -- --force` overwrites
only the promoted `config.local.yaml` (other config files are never touched).
`bun run doctor` prints the same setup-state report as `GET /api/v1/setup/state`
without a running server (`--json` for machine-readable output; exit 1 when any
check fails). It opens — and on a fresh clone creates — the instance SQLite
database via the server's lazy `getDatabase()` (the checks read in-process
state; the database handle is only passed through for model-role overrides),
and no migrations are run.

### Vendor sources

`bun run vendor:sync` is an opt-in provisioning step driven by
`vendor.manifest.toml`: a source pin clones the pinned revision; a prebuilt
pin is one entry in an array-of-tables per OS/arch (and optional backend) and
downloads only its own archive, with no source build. Sync selects the pin for
the current host; `bun run vendor:sync -- --backend <cpu|vulkan|cuda|metal>`
forces an exact backend match and an unpinned host is refused before any
download. The report prints the installed `binaryPath`, also present in
`--json` output; it is a repo-relative path, not a new config field.
It converges the gitignored `vendor/` tree (source or final binaries);
nothing under `vendor/` is committed. `bun run vendor:sync -- --dry-run`
reports what would change without network access. A dirty checkout — a
different revision or local edits — is refused, never discarded: keep your work,
then follow the printed reset hint and sync again to move to a new pin.

`bun run init -- --with-vendor` chains the same sync after config promotion
succeeds. A sync failure is reported after the promotion outcome, so a
successful promotion is never reported as a failed one.

Reset hints are platform-specific (`rm -rf` on POSIX, `Remove-Item -Recurse -Force` on Windows); vendored trees hold local source checkouts or final binaries, so Windows users build companion binaries themselves when no prebuilt is available.

## Verification

1. Web UI at `http://localhost:3000`
2. TUI via `bun run tui` in separate terminal
3. Docs at `http://localhost:3000/docs/`
4. API endpoints responding
