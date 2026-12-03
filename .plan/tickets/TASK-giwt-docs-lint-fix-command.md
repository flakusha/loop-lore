<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: giwt docs lint-fix command

**Status:** Not Started

**Git Issue:** none — decision pending, see TASK-harness-git-issue-registry-push-or-drop
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Add `giwt docs lint [--fix]`: parse markdown docs, validate against the repo doc spec + markdownlint preferences, and reformat well-formed documents in place. Read-only corps commands exist; no validate/reformat path exists.

**Context:**

Verified 2026-12-03. giwt document surface today: `docs list/show/search/dump/sync-agents` (read-only corpus ops), `plan gen-docs`/`sync-docs`, `doctor` generators emitting `.markdownlint.json`/`.prettierrc.json`/`remark.config.mjs` (giwt `src/doctor/generators/`), ticket render passing the markdownlint gate (`ticket.test.ts:359`), `plan validate` format/linkage gates. The ticket object↔md serializer exists (TASK-giwt-object-to-md-serializer-for-lossless-ticket-regeneratio, Done 2026-11-26: parse-serialize-parse fixed point). Gap: nothing applies that machinery to ARBITRARY markdown docs — `docs/`, `.plan/epics/`, research notes drift from the markdownlint preferences with no command to check or fix them; `md:lint` in the repo only reports. Fix site is the giwt package.

**Acceptance Criteria:**

- [ ] `giwt docs lint [--fix]` (name negotiable): validates target docs against the repo format spec (SPDX headers, required sections where applicable) + the markdownlint config giwt itself generates; `--fix` reformats safe violations in place (whitespace, fences, list markers), reports unsafe ones.
- [ ] Reuses the ticket serializer roundtrip property: parse-serialize-parse is a fixed point on the measured doc corpus.
- [ ] Unsafe/ambiguous rewrites are never applied silently: reported with file:line, exit non-zero.
- [ ] Tests: well-formed doc passes clean; known-violation doc fixed to clean; ambiguous doc reported-not-rewritten.
- [ ] `bun run check` green (repo side); giwt-side suite green.

**Related:** `TASK-giwt-object-to-md-serializer-for-lossless-ticket-regeneratio` (Done — reuse the roundtrip machinery, do not rebuild), `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (promotion note), giwt `src/doctor/generators/markdownlint.ts`, `epic-harness-integration.md`
