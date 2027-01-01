<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Plugin System Specification

Status: implemented. The plugin loader (`src/plugins/`) loads core/community/local plugins; core and community plugins ship under `packages/plugins/`. Provenance verification and out-of-process tool isolation exist (`plugin-provenance.ts`, `worker-host.ts`, `sandbox-runner.ts`), but the strict trust mode and subprocess sandbox mode are not wired into production config — both default off (see below).

## Implemented

- Plugin types: core (`plugins/core/`, bundled read-only), community (`plugins/community/`, provenance verified), local (`plugins/local/`, no verification).
- Provenance (`packages/plugins/src/plugins/plugin-provenance.ts`): `verifyPluginProvenance` checks the manifest hash format, signature, known publisher, and Ed25519 signature against the configured keyring, yielding tier `catalog-signed` or `local-unsigned` (core/local resolve to their own tiers unconditionally). The registry gate (`registry.ts`) runs `canEnablePlugin` at registration, stamps `trustTier` and `provenance.signatureStatus`, and refuses registration when denied. Denial only happens in `strict` trust mode; the shipped default is `permissive`, where an unverified community plugin registers as `local-unsigned`. No production code calls `setPluginTrustConfig` — strict mode is currently test-only.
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

Tool isolation is separate from the policy tag. `toolIsolationFor`
(`tool-policy.ts`) routes community tools — and local tools whose manifest sets
`isolateTools` — out of process in `executePluginTool` (`tool-executor.ts`);
core and non-isolated local tools still run in-process with full filesystem and
network access. The default runner is a throwaway worker thread
(`worker-host.ts`, empty env, JSON bridge carrying only actor/chat ids). The
opt-in subprocess runner (`sandbox-runner.ts`) adds an empty environment, no
db handle, an allowlisted capability RPC, and stdout/stderr/RPC/timeout/
concurrency quotas that kill the child on breach; it is selected by
`setCommunitySandboxMode`, which no production code calls, so the worker path
is the production default. Neither runner is an OS sandbox: there is no
portable memory cap. The strict-codegen tag remains a process requirement,
not an isolation boundary.

## Not implemented / aspirational

- Security model: OS-level sandboxing (Firecracker/WASM), a portable per-execution memory cap, network/file allowlists for in-process tools, declared-permission grants.
- Production wiring for strict trust mode and the subprocess sandbox mode (setters exist; no production caller sets them).
- Standard tool categories.

## Epics

- `.plan/epics/epic-plugin-system.md`
- `.plan/epics/epic-plugin-extension-points.md`
- `.plan/epics/epic-plugin-management-ui.md`
