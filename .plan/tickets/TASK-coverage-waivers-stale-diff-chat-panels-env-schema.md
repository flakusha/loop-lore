<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Waive stale-diff coverage floors for chat-panels and env-schema

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

The harness-next-1212 branch (39 commits behind dev at finalize time) carries zero delta on src/frontend/alpine/chat-panels.ts and packages/core/src/config/schema-class/env-schema.ts (`git diff dev...HEAD` touches only src/agent/api/commit.ts of the three), yet the diff-scoped coverage gate floors both files because the two-dot diff against current dev includes dev-side changes made after the branch point. Measured under diff-files: chat-panels 23.1% (DOM-bound Alpine panels; Playwright DOM-coverage pending — same category as the frontend module waiver), env-schema 7.1% (schema-class construction not imported by the scoped env.test.ts run). Per-file waivers floor both until real tests land (FakeEl-style panel tests; an env-schema import/exercise test) or a rebase onto current dev drops them from the diff entirely. Retire each waiver as its file recovers.

**Context:**

Precedent: per-file waivers for pre-existing debt surfaced by the diff-scoped gate (selection.ts, message-bulk.ts, htmx.ts entries in scripts/check/coverage/waivers.mjs). Waiving with a staleness citation here is narrower: the branch did not change either file at all.

**Acceptance Criteria:**

- [ ] chat-panels.ts at or above its waived floor via FakeEl/playwright tests; waiver deleted
- [ ] env-schema.ts exercised by a covering test (schema shape assertions); waiver deleted
- [ ] Waivers re-checked after any rebase onto dev (files may leave the diff)


git issue: 90678fb
