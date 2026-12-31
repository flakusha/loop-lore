<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Engram memory adapter as first external backend

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-memory-knowledge-systems

**Summary:** Build the EngramBackend adapter behind the MemoryBackend seam: POST /api/remember on write, GET /api/search plus /api/search/explain on read, /api/context token counts as budget input, behind one config URL plus token, disabled by default. **Context:** Research rev1 section 2 and rev2 section 5. Engram explain endpoint returns returned plus rejected candidates, scores, confidence decisions, budget exclusion; final_ids is rank order. **Scope:** One HTTP adapter file, config entries, stub-server tests on port 0 with owned DB per-test isolation. Out of scope: fan-out writer, fusion reader, second external. **Acceptance:** Adapter stores via remember and searches via search/explain; disabled flag equals zero code path; stub tests pass; native-only suite green. **Caveats:** Partial failure: adapter-local only, no fan-out yet. Rollback: remove adapter file, flag stays off. Stale state: none persisted locally. Observability: adapter errors logged, never thrown to caller. Authorization: token from env, never committed.

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
- [ ] External results can never set `pinned` (adapter drops/ignores pinned flags; test proves a pinned-marked external hit does not bypass budget/filter)
- [ ] External hits enter at rank phase and are charged against the section token budget + `maxPerMessage` (no post-budget append; see BUG-keyphrase-forced-recall-bypasses-the-memory-token-budget)
- [ ] External results are ranked by scope/privacy/semantic floor only, not by comfort/intimacy/mood gates (inputs are neutral constants until TASK-wire-real-comfort-intimacy-and-mood-inputs-into-memory-injec lands)

## Resolution (2026-12-31, beyond-0101b lane C — PARTIAL, zero code)

LIVE but not built, and not a small slice: grep `EngramBackend|engram|MemoryBackend` in `src/memory/` = 0 matches — the `MemoryBackend` seam this adapter plugs into does not exist yet, so the adapter cannot land as "one HTTP file" without first designing the seam + fusion/budget integration. Per lane-C contract (no sprawling adapter builds) recorded PARTIAL with exact remainder; no code changed.

Exact remainder:
1. Define `MemoryBackend` seam (store/search/context-counts) beside `src/memory/types.ts` (currently types only, no backend interface); native store becomes first impl.
2. `src/memory/engram-backend.ts`: POST /api/remember on write, GET /api/search + /api/search/explain on read, /api/context counts as budget input; config URL+token in `src/config/` memory section, disabled by default (disabled = zero code path: no client constructed).
3. Acceptance invariants from AC above: external hits never set `pinned`; enter at rank phase charged to section budget + `maxPerMessage` (no post-budget append); ranked by scope/privacy/semantic floor only (neutral comfort/intimacy/mood constants until wire-real-inputs ticket lands).
4. Stub-server tests on port 0, owned DB per-test isolation; native-only behavior unchanged byte-for-byte when disabled.
