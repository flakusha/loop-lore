---
name: worktree-merge
description: >
  Merge and rebase operations for loop-lore worktrees. Handles branch
  integration, conflict resolution, and signed merge commits.
  Trigger: "merge branch", "rebase onto", "integrate branch", "/merge", "/rebase".
---

<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Worktree Merge & Rebase

## Overview

Loop-lore uses git worktrees for parallel development. The worktree CLI
(`giwt <command>`) manages merge/rebase operations
within the `tree/` directory.

**Default base branch**: `dev` (protected branches: master, main, stg, dev).

---

## Commands

### Merge

Merges a source branch into a worktree's current branch:

```bash
giwt merge <worktree-branch> <source-branch>
```

Example:

```bash
giwt merge feat feature-api
# Merges 'feature-api' into the 'feat' worktree's branch
```

### Rebase

Rebases a worktree's branch onto a target (default: the main checkout's
current branch, typically `dev`):

```bash
giwt rebase <worktree-branch> [onto]
```

Example:

```bash
giwt rebase feat         # rebase feat onto default base
giwt rebase feat develop # rebase feat onto develop
```

> Worktree-layout commands (`new`, `create`, `merge`, `rebase`, `remove`,
> `cleanup`) must run from the repo root — the CLI rejects them when invoked
> from inside `tree/*`. Issue/ticket commands and read-only queries work from
> any checkout.

---

## Pre-flight Checks

Before merge/rebase, the CLI:

1. **Verifies worktree exists** — exits with error if branch has no worktree
2. **Verifies source/target branch exists** — exits with error if not found
3. **Checks for uncommitted changes** — warns and exits if dirty

If dirty, stop and report. Do not stash/reset/commit on the dev checkout or
bypass giwt. In the owning worktree, prefer finishing/committing the intended
changes via `giwt commit-wt` (GPG-signed) before merge/rebase; if you must
preserve unrelated local work, ask the operator first and use a clearly named,
recoverable stash only inside that worktree.

---

## Conflict Resolution

### On merge conflict

```bash
# CLI exits with instructions:
cd tree/<branch>
# Resolve conflicts in files, then stage only resolved files:
git add <resolved-files>
# Complete the merge with a GPG-signed commit (preferred: giwt commit-wt from repo root/worktree flow).
# If you must finish the in-progress merge commit manually, keep GPG signing enabled
# (use the repo/agent signing config; never --no-gpg-sign/commit.gpgsign=false).
```

### On rebase conflict

```bash
# CLI exits with instructions:
cd tree/<branch>
# Resolve conflicts in files, then stage only resolved files:
git add <resolved-files>
git rebase --continue   # keeps commit signing as configured; do not bypass GPG

# Abort only with explicit operator direction / when the rebase is the wrong fix:
git rebase --abort
```

---

## Signed Merge Commits

**All commits — including merge commits — must be GPG-signed.**

giwt auto-signs merge commits (and all `commit-wt` / `finalize` commits).
When `AGENT_GPG_KEY_ID` is set in `.credentials.env` and the secret key
is available, `merge` and `finalize` pass `-c commit.gpgsign=true
-c user.signingkey=<key>` to git automatically.

If `/tmp/gpg-loopback` exists (non-TTY wrapper), it is used as
`gpg.program` for merge commits. See `.agents/skills/giwt-usage/SKILL.md` for details.

### Verification

After any merge, verify the signature:

```bash
git log --show-signature -1
git verify-commit HEAD
```

Both should confirm: Good signature from agent key.

### Manual Merge Commit (Conflict Resolution)

Prefer `giwt commit-wt` / giwt-managed flow so GPG signing and worktree policy
stay consistent. If a manual in-progress merge commit is unavoidable, keep GPG
signing enabled and use the configured agent key/identity; never disable signing
and never use raw force/push. Ask the operator if signing/pinentry fails.

---

## Typical Workflow

```bash
# 0. Unlock GPG (once per session, in real terminal)
giwt gpg-unlock

# 1. Create feature worktree (from repo root)
giwt new feature-xyz dev

# 2. Work on feature (commits happen in tree/feature-xyz)
cd tree/feature-xyz
# ... implement feature ...
# Commit with GPG signing (giwt commit-wt)

# 3. Sync with dev before merge (back at repo root)
giwt rebase feature-xyz dev

# 4. Or merge another branch in (auto-signed)
giwt merge feature-xyz other-feature

# 5. Verify signature after commit
cd tree/feature-xyz
git log --show-signature -1

# 6. Finalize: run checks, signed merge to base, remove worktree
giwt finalize feature-xyz
# Or: giwt agent-merge feature-xyz
```

---

## Hard Rules

- **NEVER force-push** after rebase on shared branches
- **Always verify** signature after merge commits: `git log --show-signature -1`
- **On conflict** — resolve manually, never `git add .` blindly; stage only resolved files
- **Check dirty state** before merge/rebase — stop/report; do not bypass giwt or GPG policy
