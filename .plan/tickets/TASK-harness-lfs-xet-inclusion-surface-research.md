<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: LFS/Xet inclusion-surface research

**Status:** Not Started
**Priority:** Low
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Research ticket: decide whether `git-lfs` and Xet belong in the harness/giwt inclusion surface, and if so, as which concrete rows. No code — a decision doc with a per-tool verdict (in-scope with classification proposal, or out with reason).

**Context:**

Starting evidence, verified 2026-12-03. Neither `lfs` nor `xet` appears anywhere in giwt `src/`/`scripts/` or lolo `src/`; no `.gitattributes` handling on either side. giwt's binary answer today is git-annex only (two-token `annex <op>` policy, `backup annex-sync`, dump symlink-awareness). Environment: `git-annex` and `git-lfs 3.8.1` installed; no `xet`/`git-xet` binary. `git lfs <op>` through the `giwt git` passthrough hits the err-closed default today (`policy.ts`: unknown subcommands blocked, not guessed) — inclusion means explicit allow-list rows, not a classifier code change. Concrete inclusion-surface questions for the verdict:

1. Passthrough classification: which `git lfs` subcommands are RO (`ls-files`, `status`, `env`?), which RW opt-in (`pull`, `push`, `fetch`, `checkout`?), which deny (`migrate` rewrites history; `untrack`/`uninstall` mutate repo config)?
2. Smudge/clean vs sandbox caps: LFS smudge materializes full content at checkout — `MAX_WORKTREE_BYTES` / `measureDirectoryBytes` counts materialized bytes, so an LFS-heavy worktree can blow caps that pointer bytes would pass. Annex has the same shape (dead symlinks vs content); state how each tool composes with the caps.
3. Xet: content-defined ~64 KB chunking, byte-level dedup — relevant only if weights/datasets ever live in-repo (today they do not). Default verdict should be out-of-scope with a re-check trigger (first in-repo weight/dataset proposal).
4. DVC/lakeFS/Dolt are dataset pipelines, not VCS backends — confirm out of scope for the `VcsBackend` seam in the doc.

**Acceptance Criteria:**

- [ ] Decision doc (research note under `.tmp/research/`, filename-dated) with a per-tool verdict table: in-scope rows (exact subcommand classification) or out with reason + re-check trigger.
- [ ] Smudge/clean interaction with `MAX_WORKTREE_BYTES` stated explicitly for LFS (and annex for symmetry).
- [ ] No code, no config, no classifier changes — verdicts only; implementation (if any) is a follow-up ticket.


git issue: 6f7c9b4

## Related Files

- `src/agent/api/sandbox.ts` (`MAX_WORKTREE_BYTES`, `measureDirectoryBytes`)
- `src/agent/api/worktree.ts` (spawn seam the verdict constrains)

**Related:** `.tmp/research/vcs-support-giwt-lolo-parity-2026-12-03-addendum-binary.md`, `TASK-harness-annex-advisory-at-agent-worktree-spawn`, `epic-harness-integration.md`
