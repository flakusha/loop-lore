<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Plugin System Specification

Status: implemented. The plugin loader (`src/plugins/`) loads core/community/local plugins; core and community plugins ship under `packages/plugins/`. Sandboxing is not implemented.

## Implemented

- Plugin types: core (`plugins/core/`, bundled read-only), community (`plugins/community/`, signature required), local (`plugins/local/`, no verification).
- Plugin manifest: `plugin.ts`/`.js` exporting the `Plugin` interface; `PluginContext` provided on `onLoad()`.
- Naming: plugins kebab-case, tools snake_case, agent roles kebab-case, events dot-separated (`chat.message.created`).
- UI component mount points: web-capable components (`type` `web`/`both`) render as inert host containers (`data-plugin-component` / `data-plugin-location` plus HTML-escaped `props` JSON) at `chat.header` / `chat.sidebar` / `chat.composer` (`src/views/chat.html`) and `admin.dashboard` (`src/views/admin.html`); `GET /api/v1/plugins/ui-components` (admin) lists them with an optional `?location=` filter. TUI-only components are never mounted into web views.
- Registry API (admin-only, mounted on the versioned admin surface at `src/routes/v1/admin-surface.ts:40`): `GET /api/v1/plugins`, `GET /api/v1/plugins/discover`, `POST /api/v1/plugins/install` (`{ name }`), `DELETE /api/v1/plugins/:name` (disabled plugins only), `POST /api/v1/plugins/:name/enable`, `POST /api/v1/plugins/:name/disable`, `GET`/`PUT /api/v1/plugins/:name/config`. Route definitions: `src/routes/plugins/index.ts`, `src/routes/plugins/mgmt.ts`, `src/routes/plugins/config.ts`.

## Approval origin-scoping (migration 017)

Plugin approval/state is keyed by `(name, origin)`, not by name alone.
Migration `src/db/migrations/017_plugin_state_origin_key.ts:5-10` rebuilt
`plugin_state` with a composite primary key (`:26`): migration 014 had made
`name` the sole PK while every read used `(name, origin)`, so a same-name
write could re-point a core row to another origin and reset its approval,
re-enabling a deliberately disabled core plugin. NULL-origin backfill rows
survive the rebuild unchanged (`:10`, `:29-32`).

Runtime reads and writes honor the same scope:

- `packages/plugins/src/plugins/config-store.ts:9` — stored config and
  approval reads/writes are scoped by `(name, origin)`; a row earned by one
  origin is invisible to another (`:29-42`).
- `packages/plugins/src/plugins/config-store.ts:60-64` — only `core`
  self-approves by default (single definition shared by the loader and the
  store, so the two cannot drift); non-core origins land disabled until an
  admin decision.
- `packages/plugins/src/plugins/loader.ts:45-48` — the scanned roots map
  directory to origin (`core` / `community` / `local`); `:77` — approval is
  decided per plugin by `isPluginActive`, scoped by `(name, origin)`.
- Fail-closed on read failure: a transient `plugin_state` read failure
  disables the plugin, including a core one; only the missing-table
  first-boot case falls back to the origin default
  (`packages/plugins/src/plugins/loader.discovery-failures.test.ts:143-144`).

## Extension points (design)

- Tools (AI-executable functions), agent roles, API routes, UI components, event handlers, DB migrations.

## Tool policy tags

`ToolDefinition.policy` (`src/plugins/tool-policy.ts`) is a **process requirement**, not isolation.
The only tag is `requires-strict-codegen`: the tool refuses to run unless the
process was started with Bun's `--disallow-code-generation-from-strings=strict`,
which closes the string-to-code escape (`eval`, `new Function`, `node:vm`,
run-time `data:` imports) for the whole process. `executePluginTool` re-evaluates
the tag on every invocation, so a tool cannot be grandfathered in by having run
before it was tagged.

Plugin tools still run in-process with full filesystem and network access. The
tag is neither a sandbox nor a boundary; stronger isolation is future work
(gated on `Bun.ModuleGraph` leaving `experimental`).

## Not implemented / aspirational

- Security model: sandboxing (Firecracker/WASM), network/file allowlists, per-execution resource limits, declared-permission grants, signed community publishers.
- Standard tool categories.

## Epics

- `.plan/epics/epic-plugin-system.md`
- `.plan/epics/epic-plugin-extension-points.md`
- `.plan/epics/epic-plugin-management-ui.md`
