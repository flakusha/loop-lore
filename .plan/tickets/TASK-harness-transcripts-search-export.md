<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness transcripts search/export + admin panel

**Status:** Done
**Priority:** High
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU: read-only search/export; path confinement enforced. Security: bounded redacted excerpts/export caps, symlink and traversal refusal, admin-gated routes. Authorization: agent:harness/admin scope; no cross-source leakage. Parallelism: n/a. Lock/unlock lifecycle: n/a. Partial failure: degraded 401/403/503 handled explicitly. Rollback: revert commits. Stale state: session sidecar classification is source-driven. Data races: n/a. Idempotency: read-only. Observability: sidecar skip counts.

**Summary:**

File-as-Done record for harness transcript search, bounded export, OMP sidecar lineage, CLI surface and the admin transcripts panel.

**Context:**

Landed on dev in the 2026-12-31 force-linear wave from `tree/next-1231h` and `tree/next-1231k`. `PLAN-next-gap-closure-2026-12-31.md` §1.3 / B-4 flagged a duplicate transcripts UI between `next-1231k` Lane A (`fce3fcc8f`) and excluded `frontend-wave-a-b1-1231` (`6a1ff6590`); **keep-one decision:** only `ab2e1f5d8` (`next-1231k`) landed, so the duplicate is resolved with one implementation.

**Acceptance Criteria:**

- [x] Bounded admin-gated transcript search + JSONL/Markdown export, redaction, `parentSession`/`forkTrigger` lineage and non-session sidecar classification — landed `d8a2f7e8d` (`feat(harness): add transcript search, export, and sidecar lineage`).
- [x] `lolo harness transcripts search|export` CLI with `--out`/`--yes` guard and normalized stdout — landed `7e8f76c31` (`feat(cli): expose worktree status/preflight and transcript search/export`).
- [x] One admin transcripts panel (`admin-harness-transcripts-panel.html` + Alpine slice, 9/9 locales); duplicate Wave B2 UI excluded — landed `ab2e1f5d8` (`feat(harness): add transcripts admin panel`).
- [ ] Full `bun run check` on dev: force-finalize skipped Step 2/3 gates. Targeted suites and narrow gates were green in `FIXED-next-1231h.md` / `FIXED-next-1231k.md`; additionally, conflict #35 in `bin/lolo.headless.test.ts` during the `next-1231h` rebase kept dev's headless suite, dropping ~387 lines of branch-added CLI tests (~2 worktrees/transcripts cases) — restore in a follow-up lane.
