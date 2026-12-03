<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: annex advisory at agent worktree spawn

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Agent worktrees spawn via raw `git worktree add` with no annex awareness: annexed files whose content is not present locally appear as dead symlinks and the agent discovers it mid-task. Probe `.git/annex` + `git annex find --not --in here` at spawn and report, mirroring giwt's `annexAdvisory` — advisory only, never a spawn failure.

**Context:**

giwt's dump gate (giwt `src/backup/annex-gate.ts`) stores annex symlinks, not content, and raises a loud advisory (count + sample paths + remediation) when dropped-but-present files exist; detection is filesystem-only (`.git/annex` presence) with zero spawn cost for non-annex repos. The harness spawn seam (`src/agent/api/worktree.ts`, `gitWorktreeAdd`) has no equivalent: `REF_RE` validation, GPG-pinentry detection, slot queue and `MAX_WORKTREE_BYTES` caps exist, but content-absent annexed files surface only as dead symlinks. Keep the ladder: probe, report, continue — not a backend change, not a giwt dependency.

**Acceptance Criteria:**

- [ ] Spawn probes `.git/annex` presence filesystem-only; absent = zero extra spawns.
- [ ] When present, run `git annex find --not --in here` and attach count + sample paths to the spawn result.
- [ ] Probe failure (no git-annex binary, command error) degrades to a note, never fails the spawn.
- [ ] Unit tests: non-annex repo (no spawn), annex-clean repo (empty), annex with dropped content (reported), probe failure (note, spawn succeeds).

## Related Files

- `src/agent/api/worktree.ts` (`gitWorktreeAdd` — probe seam)
- `src/agent/api/sandbox.ts` (`measureDirectoryBytes` — symlink accounting stays as-is)

git issue: 3bca275


**Related:** `.tmp/research/vcs-support-giwt-lolo-parity-2026-12-03-addendum-binary.md`, `epic-harness-integration.md`
