<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Routes residual typed-Ctx casts

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-route-error-boundaries-1228p.md
**Tags:** routes, types, hygiene
**Caveats:** narrow non-`any` body casts remain where routes have no body schema; actor-memories expand now 404s early on missing params; ticket-index sync deferred to post-merge

**Summary:**
Replace residual `(ctx as any)`, `(opts.database as any)` and `as any` casts
in seven route files with the typed `requestAuth`/`HandlerOpts`/`database`
helpers, with no response-shape or behavior change.

**Context:**
Plan slice S4 from `.tmp/intercom/PLAN-next-cycle-1228p.md`. Usage bypassed
the single typed auth/DB boundary in `src/routes/http-utils/handler-context.ts`.
Residual non-`any` boundary casts stay where the route has no validation
schema. Ticket-index reconciliation is deferred to post-merge (linked
worktree; no `giwt sync` run).

**Acceptance Criteria:**

- [x] `sessions-switch.ts` uses typed `ctx.params.id`
- [x] `model-comparisons-analytics.ts` uses `requestAuth(ctx).t?.()`
- [x] `actor-memories.ts` uses `readEntityParams`, `requestAuth` and typed
      `opts.database`/`ctx.request.url`
- [x] `users/me.ts` and `users/manage.ts` use typed `ctx.body`, `ctx.params`
      and `requestAuth`
- [x] `api-keys.ts` uses `requestAuth` and typed `ctx.params.provider`
- [x] `world-lore-entries.ts` uses typed `database` without `as any`
- [x] `rg` shows zero `(ctx as any)` / `(opts.database as any)` / `as any`
      in the owned files; targeted tests, backend typecheck, dprint and eslint
      green

## Resolution

Shipped in `423f750a602e8bf04a674876b2ff63749f24bf03`
(`refactor(routes): replace residual ctx and database any casts`). Root
cause: leftover `any` casts bypassed the typed handler context and DB schema
boundary; replaced with `requestAuth`, typed `ctx.params`/`ctx.body`,
`readEntityParams` and typed `database`.

Verification (from `.tmp/intercom/FIXED-next-cycle-1228p-L4-typed-ctx.md`):
`bun test --isolate` across 8 route suites → 102 pass / 0 fail across 8
files; `bun run typecheck:backend` exit 0; dprint and eslint clean; `rg`
confirmed zero residual `as any` in owned files. Evidence:
`.tmp/intercom/FIXED-next-cycle-1228p-L4-typed-ctx.md`. Ticket-index sync
deferred to post-merge.