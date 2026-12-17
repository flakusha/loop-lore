<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Docs README and spec path drift 1216

**Status:** In Progress
**Priority:** medium
**Effort:** Small
**Epic:** epic-docs-reconciliation
**Tags:** docs
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 1, P2).

Problem/Evidence:

- `docs/README.md:26` carries stale PostgreSQL wording; `docs/README.md:73` shows a stale `.plan/` tree.
- `character-world-boundary.md` and `group-chat.md` point at stale `src/` paths; older specs show systematic route drift.
- No `src/` path-existence check exists yet (docs-coverage section 5.1-5.3, 5.6).

**Context:**

Docs drift audit from REVIEW-ticket-gaps-1216.md (proposed filing 1) found stale PostgreSQL wording and a stale `.plan/` tree in `docs/README.md` plus systematically stale `src/` route paths in specs, with no automated path-existence check. This ticket covers the documentation fixes and a scoped checker script; CI/check-pipeline wiring is deliberately left to `TASK-ci-docs-drift-gate-in-pr-checks`.

**Acceptance Criteria:**

- [x] README PG wording and `.plan/` tree fixed (`docs/README.md:26`, `:73`).
- [x] Stale `src/` paths repointed in `character-world-boundary.md`, `group-chat.md`, and older specs with route drift.
- [x] Path-existence check script added per docs-coverage 5.1-5.3, 5.6 and green.
- [x] Cross-ref `TASK-author-docs-spec-deployment-...` kept adjacent, not duplicative.

**Notes:**

- `character-world-boundary.md` pointers (`src/routes/characters/update.ts`, `src/routes/worlds/worlds.ts`) and `group-chat.md` `src/components/chat/chat-header.html` verified already correct on dev — no change needed; `src/routes/chats.ts` pointers repointed to `src/routes/chats/`.
- Sweep also fixed PG dialect-swap wording in `docs/spec/architecture.md` and `docs/spec/schema.md` (same drift class as README).
- Check script: `scripts/check/docs-paths.mjs` (`bun run docs:paths`), scoped to `docs/spec` + `docs/architecture` + `docs/frontend` + `docs/README.md`; aspirational/negated refs allowlisted with reasons in-script. CI/check-pipeline wiring deferred to `TASK-ci-docs-drift-gate-in-pr-checks`.
- Fix commit: `dfbbe7a16` (docs: fix README and spec path drift, add docs path check); SHA recorded in follow-up commit.

git issue: 56079af
