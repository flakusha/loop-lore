<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Tool-result instruction carriage for harness runs

**Status:** Not Started

**Priority:** Medium

**Effort:** Small

**Epic:** epic-harness-integration

**Caveats:** security: tool results are untrusted text — an `_instruction` field must be renderable only from the trusted wrapper side, never copied from raw tool output; partial failure: missing instruction renders exactly as today.

**Summary:**

Let harness tool results carry a trusted `_instruction` follow-up note (omp injects per-tool-call guidance), and escape `<prior-harness-runs>` section content so recalled run text cannot break out of its delimiters.

**Context:**

Audit `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§1 tool-dispatch row, §3.7): no `_instruction` field exists anywhere in the harness grep; guidance is system-prompt/carriage-based only. Dedup: no existing ticket matches `_instruction` carriage or prior-runs escaping (grep `.plan/tickets` 2026-12-12).

**Acceptance Criteria:**

- [ ] Tool-result envelope accepts an optional `_instruction` set by the wrapper/registry side only; raw tool output cannot smuggle one (negative test).
- [ ] `<prior-harness-runs>` content escaped against delimiter breakout (test with hostile run text).
- [ ] Results without the field render byte-identical to today.
- [ ] `bun run check` green on touched suites.


git issue: f0d7dbb

## Related Files

- `src/harness/tool-registry.ts`, `src/integrations/harness/dispatch.ts` (`<prior-harness-runs>` seam)

**Related:** `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§3.7)
