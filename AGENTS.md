<!-- SPDX-License-Identifier: LGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# AGENTS.md

Durable entrypoint for coding agents working in loop-lore. Prefer live code/config over prose; when docs disagree, follow the precedence below.

## Source of Truth (Precedence)

1. **`AGENTS.md`** — project conventions and operating rules (this file).
2. **`.agents/references/banned-patterns.md`** and **`.agents/references/recommendations.md`** — review rules; **`.agents/skills/giwt-usage/SKILL.md`** — giwt command reference.
3. **`src/`** and runnable config/scripts — executable truth; verify with `bun run check` and targeted tests.
4. **`docs/spec/*`** — design specs (aspirational; may lag code).
5. **`docs/meta/code-practices-improvements/*`** — research notes, not requirements unless reflected in code.

⚠️ **Zod/TypeBox trap:** Specs/examples that mention Zod schemas in `src/schemas/` are stale. `src/schemas/` holds domain types (not request validation) and is imported by runtime code. Request/route validation uses **Elysia `t` (TypeBox)** under `src/validation/schemas/`.

## How the Application Is Organized

Loop-lore is an LLM RPG/chat platform (SillyTavern-inspired, not a reimplementation) with a Bun/TypeScript backend, a web UI, and a TUI.

- **Runtime/language:** Bun + TypeScript (strict). Run with `bun`/`bun run ...`.
- **Persistence:** `bun:sqlite` with Kysely; schema types are generated from migrations (migrations are source of truth). PostgreSQL is a dialect-swap target, not a separate schema.
- **Interfaces:** Web UI (htmx + Alpine.js, server-rendered views/static assets) and TUI (pi-tui, subpath imports only).
- **Core boundaries:**
  - `src/routes/` + `src/server/`/`src/elysia-app.ts`: HTTP entry/composition.
  - `src/db/` + `src/db/migrations/`: persistence, migrations, generated schema artifacts.
  - `src/validation/schemas/`: request validation (TypeBox/Elysia `t`).
  - Domain/service modules under `src/` (chat/generation/story/turning/characters/rpg/assets/memory/plugins/etc.): business logic; keep DB-specific imports out of services/controllers except through Kysely/db boundaries.
  - `src/frontend/`, `src/views/`, `src/public/`, `src/tui/`: UI surfaces.
  - `tests/` and colocated `*.test.ts`: verification; prefer targeted tests for the code you changed.

Discover real module boundaries with `fd`, `rg`, and `ls` before editing; do not assume a directory list in docs is complete.

## How the Repo Is Organized (Stable Map)

- `src/` — application code (backend, UI, TUI, domain modules, shared utilities).
- `packages/` — workspace packages (shared/core/i18n-style packages; inspect `packages/*/package.json` for current roles).
- `docs/spec/` — product/technical specs (aspirational).
- `docs/frontend/` — frontend/UX specs.
- `docs/meta/` — research/notes (non-binding unless adopted in code).
- `.plan/` — tickets/epics/planning artifacts (source of truth for tracked work).
- `scripts/` — check/build/dev scripts; package scripts are the stable entrypoints.
- `configs/` — example/config templates.
- `tests/` — e2e/integration-style test trees; many unit tests also live beside code.
- `.agents/` — agent references/skills.
- `.tmp/` — local scratchpad/tool cache (gitignored; never commit).

For current structure, use:

```bash
ls -la
cat package.json
fd . src --max-depth 2 --type d
rg "<symbol-or-pattern>" src tests
```

## Quick Start

```bash
# 1. Discover structure and live entrypoints
ls -la && cat package.json

# 2. Find relevant specs/code
fd . docs/spec docs/frontend --type f | head -40
rg -n "<topic>" src docs/spec docs/frontend .plan

# 3. Verify (targeted first, then required gates)
bun run check
bun run test:unit
```

Use package scripts as the stable interface (`bun run ...`). For the current gate set/names/modes, inspect `package.json` and the check-runner config under `scripts/check/` (especially the gate table); do not rely on a copied gate list in docs.

## Coding Conventions

- **Types:** interfaces over type aliases for object shapes; enums/unions for fixed sets; strict TypeScript.
- **Files:** one feature/concern per file; keep modules small and cohesive. Use the file-size gate/script as the live limit source; prefer splitting over exemptions. `index.ts` exports the public surface.
- **Naming:** `camelCase` vars/functions, `PascalCase` types/classes, `UPPER_SNAKE_CASE` constants.
- **Async:** handle every promise (`await` or explicit `.catch()`); no bare `.then()` chains; no silent swallowed errors.
- **JSDoc:** minimal. `@throws` is required when a function throws, returns an error Result, or rejects. Add `@param`/`@returns` only when types are not self-explanatory. No boilerplate examples.
- **Imports:** do not import DB-specific modules into services/controllers; depend on Kysely types/db boundary.
- **Docs:** avoid volatile numeric counts/timings or feature-status tables in committed docs unless they are a policy/contract value sourced from config; prefer durable rules and pointers to live commands/files. `README.md` is canonical — keep `docs/i18n/README.*.md` translations in sync with it.
- **Tags:** do not create git tags; release tagging is a human decision.

See `.agents/references/recommendations.md` and `.agents/references/banned-patterns.md` for the full pattern/anti-pattern set.

## Scratchpad / Tool Cache

- Put temporary artifacts in `.tmp/` (repo root) or a worktree-local `.tmp/`. Never place scratch files in `src/`, `tests/`, `docs/`, or repo root.
- `.tmp/` is gitignored and disposable; do not rely on it surviving cleanup/finalize.
- Point tools that emit transient output at `.tmp/<tool-name>/` when configurable.
- Keep handoff/debug notes small and durable; delete scratch before merge/finalize.

## Worktree / Git Safety (Mandatory)

- The dev checkout is read-only for agents. Do **not** run mutating git operations on the dev checkout (`git commit`, `stash`, `reset`, `rebase`, `merge`, `push`, worktree-mutating commands, etc.).
- All mutating work happens in an isolated worktree under `tree/` and flows through `giwt` (`giwt new`, `giwt commit-wt`, `giwt rebase`, `giwt finalize`, etc.). Use the pinned giwt entrypoints (`bun run ...` or `bun node_modules/giwt/src/cli.ts ...`) when version pin matters.
- If a `giwt`/tooling command fails, **stop and report the failure**. Do not bypass with raw git.
- **GPG signing is required.** Never disable/bypass signing (`commit.gpgsign=false`, no-sign flags, etc.). If signing/pinentry fails, stop and report; warm the agent with `giwt gpg-unlock` when appropriate.
- **`ctx_patch`/`ctx_read` paths must be ABSOLUTE when working in a worktree.** The lean-ctx server resolves relative paths against its own root (the dev checkout) and a bash `cd` never changes that root — relative paths silently edit dev. Shell- or hook-expanded paths (`~`, `$PWD`) are NOT absolute; type the full `tree/<name>/...` path.
- After your first edit in a session, run `git status --short` in the dev checkout; if it lists your files, you leaked: restore dev byte-identical, redo the edit with absolute paths, and report the incident.

## Verification Before "Done"

- Run `bun run check` before reporting work as done. Treat stale or failed reports as unverified.
- Use targeted tests for changed behavior; add/adjust tests when behavior changes or risk warrants it.
- `bun run check` writes a machine-readable report under `.tmp/` (canonical path and run id are printed by the runner). The check/gate inventory, gate names, modes, and skip/advisory behavior are defined by scripts/config (`scripts/check/parallel/gate-table.mjs`, check scripts, `package.json`) — consult those live sources instead of copying lists into docs. Machine-readable query: `bun run check:gates` (all gates), `bun run check:gates -- --gate "<name>"`, or `--subset fast|default|full` (`scripts/check/parallel/gate-manifest.mjs`, derived from the gate table + package scripts).
- For gate-specific debugging, read the failing gate's full log/artifact path printed by the runner rather than rerunning blindly.

## Database / Migrations

- Migrations under `src/db/migrations/` are the schema source of truth. Schema/manifest/validation/helper artifacts generated from migrations are not hand-edited; regenerate via the package scripts when schema changes.
- **Append-only policy:** never delete, rename, or renumber an applied migration filename (the filename is the applied migration identity). To change schema behavior, add a new forward migration.
- **Adding schema changes:** append a new top-level `NNN_*.ts` migration (next number = max existing numeric prefix + 1). Use `src/db/migrations/` and `src/db/migrations/README.md` as the live source of next numbering. Only extend an unshipped HEAD migration when that is the intended local workflow. Do not create side directories for migration ordering.
- Keep migration/runtime contracts aligned (`up`/`down` exports, migration filename format, `getMigrationFiles()` behavior in `src/db/migrate.ts`).

## Plan / Ticket Status Vocabulary

- Ticket/plan status vocabulary is controlled by `giwt.toml` (`[status.aliases]` and the closed status set used by plan validation). Use the canonical closed statuses and aliases defined there; do not invent new status spellings in docs or tickets.
- `.plan/` is the tracked planning surface; regenerate/sync plan artifacts only through the project/giwt commands intended for that purpose.

## Issue Tracking

- Use the project's native issue/plan workflow (`giwt` ticket/issue commands and `.plan/tickets/` as configured). Follow the repo's existing ticket conventions instead of creating ad-hoc tracking files.
- For task decomposition, keep durable work items in tickets/plan artifacts; keep ephemeral scratch task state under `.tmp/` when needed.

## Agent Workflow

1. Read relevant specs/docs and local skills/references for the touched area.
2. Inspect existing code paths before editing (`rg`/`fd`/`ls`; use focused reads).
3. Make the smallest correct change; keep boundaries and conventions intact.
4. Run required verification (`bun run check` and relevant tests). If tooling fails, stop and report.
5. Report what changed, what was verified, and any remaining risk/blocker.

## Config / Secrets

- Do not commit `.env` or secrets. Use `.env.example` / documented config templates.
- Prefer explicit config/schema paths and env handling already used by the project; keep frontend/backend/config contracts in sync when changing config.

## Finalization Notes

- `giwt finalize` is the normal path for landing worktree branches. It runs required checks and handles the worktree lifecycle.
- Destructive/manual recovery steps require explicit user direction. When blocked by tool/environment failures, preserve evidence and report clearly.
