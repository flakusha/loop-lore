<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Skills loader quarantine and harness memory tools

**Status:** Not Started

**Priority:** Medium

**Effort:** Medium

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: quarantined skill rows may change between load and call — enforce at load, re-check at call; security: a quarantined skill must never reach the model even via a hand-built manifest; authorization: memory tools scoped to the calling principal only; partial failure: quarantined skills are skipped with an auditable note, loader never throws on one bad skill.

**Summary:**

Enforce skill trust/quarantine in the loader itself (not only the tool wrapper), and register scoped harness-memory read/write tools in the harness tool registry.

**Context:**

Audit `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§1 skills/memory rows, §3.6): the `skills` tool exists (`src/agents/skills/tool.ts:createSkillsTool:64`, registry row `tool-registry.ts:162`) but trust/quarantine is enforced only in the wrapper, not `src/agents/skills/loader.ts`; `MemoryScope` already includes `"harness"` (`src/memory/types.ts:31-37`, ticket Done) yet no memory tool is in the 7-tool registry (`tool-registry.ts:97-171`). `TASK-harness-skills-runtime` covers loader creation/triggers/curator — its premise is partly shipped now; this ticket owns only the hardening + memory-tool remainder.

**Acceptance Criteria:**

- [ ] Loader refuses quarantined/untrusted manifests before any consumer sees them (test bypassing the tool wrapper).
- [ ] Memory read/write tools registered in `tool-registry.ts`, scoped to `harness` memory scope and the calling principal.
- [ ] No new scope enum; reuse `MemoryScope` and existing provisioning guards.
- [ ] Unit tests incl. wrapper-bypass case; `bun run check` green.


git issue: 206892f

## Related Files

- `src/agents/skills/loader.ts`, `src/agents/skills/tool.ts:64`
- `src/harness/tool-registry.ts:97-171`, `src/memory/types.ts:31-37`

**Related:** `TASK-harness-skills-runtime.md`, `TASK-harness-memory-scope-for-exec-log-recall.md` (Done), `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§3.6)
