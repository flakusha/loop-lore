<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: transparent native-to-lean-ctx adapter for file ops

**Status:** Not Started
**Priority:** Low
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Native `read`/`edit`/`glob`/`grep` remain the default file tools; lean-ctx only when explicitly invoked. A transparent adapter routing native calls through lean-ctx is deferred — document the choice in the prompt instead. This ticket tracks the decision and the prompt doc, not adapter code.

**Context:**

No on-the-fly conversion of native calls to lean-ctx equivalents exists at the harness level — conversion happens only when the model chooses the external tools (`src/harness/external-tools.ts`). The review (§5) lists a transparent adapter as planned but deferred: auto-fetching anchors for `ctx_patch` costs an extra round trip (latency), and strict validation is the safer default today. Revisit only when prompt documentation measurably fails (models repeatedly reaching for the wrong tool family). Until then the cheapest correct move is one prompt paragraph, not a second calling convention.

**Acceptance Criteria:**

- [ ] Prompt docs state when to use native file tools vs `ctx_*`/`rtk` equivalents and why no transparent routing exists.
- [ ] No adapter code ships; no second calling convention to maintain.
- [ ] Revisit criterion recorded: repeated wrong-family tool choice in harness transcripts.
- [ ] Skipped-work note (`native→lean-ctx` adapter) with the latency/strictness rationale, per ponytail.

## Related Files

- `src/harness/external-tools.ts` (explicit-invocation seam — unchanged)
- Prompt assembly carrying the tool docs (assistant prompt sections)

**Related:** `.tmp/research/harness-toolcall-improvement-review-2026-12-03.md` (§2, §7.4), `epic-harness-integration.md` (§6 RTK/lean-ctx seam)
