<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Harness Index

Status: shipped index (2026-12-16), not aspirational design. This page points at the
harness subsystem; it does not redesign it.

The harness reached loop-lore in two halves that are easy to conflate:

- `src/harness/` — the in-process tool/execution layer (tool registry, exec
  log, reports, query).
- `src/integrations/harness/` — the outbound ACP-dispatch layer (flavors,
  admission/queue, sandbox, env scrub) that drives external coding-agent
  processes on a user behalf.

## What exists

| Surface | Entry point | Notes |
| --- | --- | --- |
| Tool registry / catalog / scope gates | `src/harness/tool-registry.ts:111` (`roleRank`), `:135` (`filterRegistry`), `:186` (`schemaFor`), `:207` (`subagentSubset`); `src/harness/tool-catalog.ts`, `src/harness/tool-scope.ts`, `src/harness/tool-registry-data.ts` | Role-ranked filtering of the tool catalog handed to a turn. |
| Exec log + recorder + query read models | `src/harness/query.ts` (`listRuns`/`getRun`), `src/harness/exec-log.ts`, `src/harness/exec-recorder.ts`, `src/harness/read-models.ts`, `src/harness/reports.ts`, `src/harness/reports-spool.ts` | Append-only run record; the admin routes below read from it. |
| Turn admission + dispatch | `src/integrations/harness/dispatch.ts:262` (`admitHarnessTurn`), `:329` (`dispatchHarnessTurn`) | Admission is a separate, testable gate before any flavor runs. |
| ACP flavor → adapter factories | `src/integrations/harness/flavor-factories.ts:30` (`DEFAULT_HARNESS_FLAVOR = "omp"`), `:34` (`HARNESS_ADAPTER_FACTORIES`), `:76` (`resolveAdapterFactory`) | One flavor-to-factory map; adapter modules sit beside it (`claude-code.ts`, `codex.ts`, `cursor.ts`, `cline.ts`, `antigravity.ts`). Unknown flavors throw at resolve time. |
| Turn queue (process singleton) | `src/integrations/harness/queue.ts`, `src/integrations/harness/queue-store.ts` | Composed at boot; an unbooted/disabled integration reads 503, never auto-starts (`src/routes/harness/queue.ts:8-10`). |
| Sandbox + env scrub + repo access | `src/integrations/harness/env-scrub.ts`, `src/integrations/harness/bwrap.ts`, `src/integrations/harness/repo-access/` | Spawn-side hardening; see the module headers there for the exact rules. |
| Instance MCP adapter + agent tools | `src/harness/mcp-instance-adapter.ts`, `src/harness/memory-tools.ts`, `src/harness/ask-user-tool.ts`, `src/harness/web-tools.ts`, `src/harness/ast-grep-tools.ts`, `src/harness/worktree-tools.ts` | Tool implementations exposed through the registry above. |
| Admin HTTP surface | `src/routes/harness/index.ts:95` (`harnessRoutes`): `GET /api/v1/harness/runs` (`:109`), `GET /api/v1/harness/runs/:runId` (`:138`), sandbox files/file reads (`:154`, `:184`), `GET /api/v1/harness/stats` (`:209`), `GET`/`PUT /api/v1/harness/settings` (`:212`, `:244`); queue `POST`/`GET /api/v1/harness/queue` + cancel/priority/interrupt (`src/routes/harness/queue.ts:49`, `:146`, `:170`, `:193`, `:218`); chat queue `POST /api/v1/chats/:id/harness/queue` (`src/routes/harness/chat-queue.ts`), member-gated with per-user active-turn cap | Admin-gated (`admin.system`), except the chat queue route (chat owner/participant/`admin.chat`; 429 on cap). Mounted on the versioned admin surface (`src/routes/v1/admin-surface.ts:24`), which 308s the legacy unversioned path there. |

## Open / gaps

- `src/harness/project-metadata/resolve.ts:33` — the project-metadata layer is
  skipped in v1; a typed placeholder pins its shape. Intentional stub, not a
  shipped resolver.
- The 2026-10-07 audit in `docs/research/01-harness-integrations.md` predates
  the shipped HTTP surface; its own 2026-11-19 supersession note (lines 16-24)
  marks the stale claims. Prefer the table above over that audit body.
- No ticket pointer is asserted here for the remaining ACP control-plane
  surface; see the research doc above rather than treating absence as shipped.

## Related docs

- [`docs/research/01-harness-integrations.md`](../research/01-harness-integrations.md) — historical audit (read its supersession note first)
- [`docs/spec/plugin-system.md`](plugin-system.md) — origin-scoped plugin approval (separate subsystem, same fail-closed idiom)
- [`docs/spec/integrations-architecture.md`](integrations-architecture.md) — MCP stdio server surface the harness-adjacent inbound path uses
