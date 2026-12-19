<!-- SPDX-License-Identifier: LGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

[![EN](https://img.shields.io/badge/EN-blue)](README.md)
[![中文](https://img.shields.io/badge/中文-blue)](docs/i18n/README.zh.md)
[![Español](https://img.shields.io/badge/Español-blue)](docs/i18n/README.es.md)
[![日本語](https://img.shields.io/badge/日本語-blue)](docs/i18n/README.ja.md)
[![한국어](https://img.shields.io/badge/한국어-blue)](docs/i18n/README.ko.md)
[![Русский](https://img.shields.io/badge/Русский-blue)](docs/i18n/README.ru.md)
[![Français](https://img.shields.io/badge/Français-blue)](docs/i18n/README.fr.md)

# loop-lore

**LLM RPG Chat And More.**

Inspired by:

- [SillyTavern](https://github.com/SillyTavern/SillyTavern)
- [Odysseus](https://github.com/pewdiepie-archdaemon/odysseus)
- [Open WebUI](https://github.com/open-webui/open-webui)

loop-lore rebuilds the core — characters, chats, lorebooks, multi-backend
LLM — on a sane foundation:

- **TypeScript + Bun** — frontend and server are transpiled by Bun (no ahead-of-time compilation); native Rust/WASM stages are optional and opt-in
- **Database-backed** — `bun:sqlite` local via Kysely (`src/db/index.ts`
  `createSqliteDialect`); PostgreSQL exists only as a `DbType` enum value,
  no dialect wiring yet
- **TUI mode** — pi-tui-based terminal interface (no browser needed)
- **Web UI** — htmx + Alpine.js (lightweight; `bun run dev`/`build` run the
  frontend build via `scripts/build-frontend.mjs`)
- **Assets** — images/audio/video linked polymorphically to any entity
- **Assistant** — user-focused help (ideas, suggestions, troubleshooting)
- **Clean code** — small files, strict types, size-gated
  (`scripts/check-file-size.ts --strict`)

See [`docs/spec/architecture.md`](docs/spec/architecture.md) for the system
layers, design principles, and key decisions. The authoritative source for
project structure is `src/` and [`AGENTS.md`](AGENTS.md) — directory
listings in this README would go stale within days.

Feature status lives in [`.plan/epics-index.md`](.plan/epics-index.md); the
active workstack is the generated [`.plan/priority-matrix.md`](.plan/priority-matrix.md) — statuses
are not duplicated here. Both files are generated (`bun run plan:artifacts`
regenerates them) and may be absent on a fresh clone.

## Branches

- `dev` — default integration branch; all work lands here via `giwt finalize`.
- `stg` — stable checkpoint on top of `dev`; patch fixes only (remote ref,
  currently at the `master` tip).
- `master` — finalized releases only; tag promotion, never direct commits.

Full policy: [`docs/meta/workflow.md`](docs/meta/workflow.md) Branch tiers —
linked, not duplicated.

---

## Quick Start

```bash
# Prerequisites: Bun (https://bun.sh)
bun install
bun run db:migrate

# Start web server
bun run dev

# Start TUI (separate terminal)
bun run tui

# Run all checks (typecheck + lint + format)
bun run check

# Run tests
bun test src/
```

Full guide: [`docs/guide/getting-started.md`](docs/guide/getting-started.md).

## State & instances

Runtime data lives under the XDG state dir (`~/.local/state/loop-lore`),
one subdir per instance — never in the repo. `bun run start --instance
demo` (or `LOOP_LORE_INSTANCE=demo`) isolates a second copy; explicit
paths (`LOOP_LORE_DB_PATH`, …) override everything. Details:
[`docs/guide/state-and-instances.md`](docs/guide/state-and-instances.md).

---

## Documentation

- [`docs/README.md`](docs/README.md) — Documentation hub (philosophy, RPG
  status, full index)
- [`docs/spec/`](docs/spec/) — Core specs (architecture, characters, chat,
  RPG, encryption, telemetry, …)
- [`docs/frontend/`](docs/frontend/) — UX specs (components, chat, gallery,
  characters, …)
- [`docs/guide/`](docs/guide/) — User guides (installation, first chat,
  gallery, characters, worlds, personas, settings)
- [`docs/reference/`](docs/reference/) — Reference docs (API surface)
- [`docs/ideas/`](docs/ideas/) — Design ideas and proposals
- [`docs/meta/`](docs/meta/) — Research, assessments, reviews, workflow
- [`docs/i18n/`](docs/i18n/) — Localized README translations
- [`.plan/`](.plan/) — Task tracking (source of truth for active work)
- [`.agents/references/`](.agents/references/) — Coding conventions
  (banned patterns, recommendations)
- [`AGENTS.md`](AGENTS.md) — Agent instructions and project overview

---

## License

LGPL-3.0-or-later (core code), MIT (docs), Apache-2.0 OR MIT (plugins).
See [LICENSE](./LICENSE) and [LICENSES/](./LICENSES/) for full texts.
