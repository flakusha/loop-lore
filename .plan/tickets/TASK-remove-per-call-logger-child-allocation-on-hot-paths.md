<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Remove per-call logger child allocation on hot paths

**Status:** In Progress
**Priority:** medium
**Label:** performance
**Effort:** Medium

**Summary:**
`LoggerImpl.child()` allocates a logger and queue on every call (`packages/core/src/logger/logger.ts:204-218`). Use the existing memoized `getChildLogger(name)` helper (`packages/core/src/logger/index.ts:54-79`) for static module names on backend hot paths. Git issue `250c933`.

**Caveats:** Census: 411 production `.child(` sites = 275 backend LoggerImpl + 136 frontend LightLogger (out of scope); 263 function-body backend sites, 148 module-scope, 52 routes/middleware, 108 chat/generation/rpg/services, 400 static names vs 11 dynamic. Three per-request requestId/chatId bindings must remain `getLogger().child({...})`. Hottest files: `src/routes/messages/guards.ts` (7), `src/admin/model-roles.ts` (5), `src/generation/cancellation-actions/cancel.ts` (4), `src/admin/provider-health.ts` (4), `src/chat/service/split-execution.ts` (4). `getChildLogger` returns null while `getLogger().child` throws when uninitialized; never mutate a memoized child. Blanket LoggerImpl memoization is unsafe (unbounded keys, mutable bindings, root replacement).

**Context:**
Implemented a five-file backend slice: 24 static-name sites converted (guards 7, model-roles 5, cancellation 4, provider-health 4, split-execution 4); 0 exclusions because none of these 24 binds per-request IDs. Optional log calls use `getChildLogger(...)?` and no-op before initialization; required Logger values use `getChildLogger(...) ?? getLogger()` and still throw before initialization. Git issue `250c933`.

**Acceptance Criteria:**

- [x] Convert backend static-name hot-path sites to the existing `getChildLogger` helper
- [x] Keep per-request binding sites as `getLogger().child({...})`
- [x] Do not change logger-core API or frontend LightLogger
- [x] Targeted tests, backend typecheck, dprint, and eslint are clean
