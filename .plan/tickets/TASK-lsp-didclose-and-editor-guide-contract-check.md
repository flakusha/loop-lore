<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: LSP didClose and editor guide contract check

**Status:** Not Started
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

**Acceptance Criteria:**

- [ ] `textDocument/didClose` implemented: stale doc state dropped on close.
- [ ] Contract check regenerates/asserts the `docs/guide/editor-lsp.md` handshake snippet against `src/integrations/lsp/handler.ts`.
- [ ] Drift between guide snippet and handler fails the check.

git issue: 44bcb8b
