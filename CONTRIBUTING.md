<!-- SPDX-License-Identifier: LGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Contributing to loop-lore

Thank you for your interest in contributing!

## Quick Start

```bash
# Fork and clone
git clone https://github.com/yourname/loop-lore
cd loop-lore

# Install hooks (optional; CI blocks typecheck/lint/format/tests).
# CI does NOT gate Co-Authored-By trailers or SPDX headers (advisory only):
# preserve those two policies manually. Point your checkout at .githooks via
# the hooksPath setting (ask a maintainer for the exact one-liner; persistent
# config is theirs to run).
bun install

# Fast iteration gate; full gate before opening a PR
bun run check:fast
bun run check  # full parallel gate (skips only the browser baseline)
bun test        # unit tests
```

## Commit Guidelines

Commits should follow [Conventional Commits](https://www.conventionalcommits.org/).
The local hook BLOCKS on dprint format drift; only shfmt drift is warn-only.
`WIP:`, `fixup!`, and `squash!` are accepted locally but FAIL the PR commit
check — squash or reword them before opening a PR; `Revert "..."` passes.
For a WIP stack you can skip local hooks with `SKIP_HOOKS=1`, but that also
bypasses the two local-only policies (Co-Authored-By trailers and SPDX),
which operators must preserve manually.

```
type(scope): short description (≤72 chars)
```

Types: `feat`, `fix`, `refactor`, `chore`, `test`, `docs`, `style`, `perf`, `build`, `ci`

Example:

```
feat(assets): add image upload endpoint
fix(db): correct chat participant FK
```

## Pull Request Process

1. Create feature branch from `dev`
2. Make changes (conventional-commit format; CI enforces it on PR events only, not on direct pushes to `dev`)
3. All CI checks must pass (`bun run check`, tests)
4. Open PR to `dev`

### PR Title Format

Use conventional commit format in PR titles:

- `feat(core): add SSE streaming`
- `fix(assets): correct file path validation`

### PR Checklist

- [ ] `bun run check` passes
- [ ] Tests added/updated for changes
- [ ] Documentation updated if needed

## Development Branches

| Branch      | Purpose                  |
| ----------- | ------------------------ |
| `dev`       | Main development         |
| `release/0` | 0.x maintenance          |
| `release/1` | 1.x maintenance (future) |

## Issue Tracking

loop-lore uses **git-native-issue** for in-repository issue tracking, with
`giwt` as the canonical CLI for tickets, worktrees, and git issues.

```bash
# Create ticket + worktree
giwt ticket BUG 001 "Fix login crash"
cd tree/ticket-BUG-2025-001

# List open issues
giwt issues
```

Extended identifiers: `BUG-2025-001`, `FEA-2025-042`, `EPIC-16`, etc.

See [AGENTS.md](AGENTS.md) for full issue tracking documentation.
The `scripts/worktree/` CLI has been deleted; `giwt` is the canonical worktree CLI.

## Documentation

- CI maintenance: `docs/spec/ci-maintenance.md`
- Architecture: `docs/spec/architecture.md`
- API routes: `docs/spec/api-routes.md`

## Questions?

Open an issue with the "question" label or start a discussion.
