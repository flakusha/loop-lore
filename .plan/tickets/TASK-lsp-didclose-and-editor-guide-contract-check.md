<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: LSP didClose and editor guide contract check

**Status:** In Progress
**Priority:** low
**Effort:** Small
**Epic:** epic-editor-lsp-integration
**Tags:** lsp, docs
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 7, P3).

Problem/Evidence:

- LSP handler (`src/integrations/lsp/handler.ts`) does not implement `textDocument/didClose`, so stale document state survives close.
- The `docs/guide/editor-lsp.md` handshake snippet is not checked against `src/integrations/lsp/handler.ts`, so guide/handler drift is silent.

**Context:**

The LSP handler did not implement `textDocument/didClose`, so closed documents could retain stale state, and the `docs/guide/editor-lsp.md` handshake snippet had no contract check against `src/integrations/lsp/handler.ts`, letting guide/handler drift pass silently. This ticket adds close handling and a test that parses the guide snippet and compares it with a real `initialize` response.

**Acceptance Criteria:**

- [x] `textDocument/didClose` implemented: stale doc state dropped on close.
- [x] Contract check regenerates/asserts the `docs/guide/editor-lsp.md` handshake snippet against `src/integrations/lsp/handler.ts`.
- [x] Drift between guide snippet and handler fails the check.

Evidence (2026-12-17, worktree `tree/honkbox-conformance-1216` recreated
from dev 8a16b6c08): `trackDidClose` in `src/integrations/lsp/documents.ts`
evicts the URI from the connection doc map (unknown URI = no-op, returns
the closed URI); `handler.ts` handles `textDocument/didClose` like
didOpen/didChange (ignored pre-initialize) and cancels any still-debounced
completion for that URI via `cancelPendingForUri` in `completion.ts`
(settles empty, mirroring the supersede pattern; an already-dispatched
turn is not cancelled). Completion after close returns the existing
unknown-document `invalidParams` (`handler.ts` handleCompletion).
Guide contract pin: `lsp editor guide contract` test in
`src/integrations/lsp/stdio-server.test.ts` drives a real `initialize`,
parses the guide's ```json handshake block, and asserts capabilities
equality + serverInfo name/keys against the handler response — snippet
or handler drift fails CI. Guide snippet gained the `version` field
(placeholder `<package version>`, value intentionally unpinned) and
didClose prose. Verification: `bun test src/integrations/lsp` +
typecheck + dprint/eslint on changed files (counts in the lane report;
commit SHA appended there post-commit).

git issue: 44bcb8b
