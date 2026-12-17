<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: CI docs drift gate in PR checks

**Status:** In Progress
**Priority:** medium
**Effort:** Small
**Epic:** epic-docs-reconciliation
**Tags:** docs, ci
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 3, P2).

Problem/Evidence:

- `api-doc-drift` and `plan:artifacts:check` run fail-closed only in `deploy.yml`; `pr-checks.yml` does not run them, so doc drift is caught post-merge instead of pre-merge.

**Context:**

The doc-drift gates ran only in the local check suite; neither `deploy.yml` nor `pr-checks.yml` ran them, so drift was caught post-merge instead of in PRs. This ticket adds a fail-closed `docs-drift` job to `.github/workflows/pr-checks.yml` covering `api-doc-drift`, `docs:paths`, and `plan:artifacts:check`; the plan-artifacts step generates before checking because the six `.plan` artifacts have no committed baseline.

**Acceptance Criteria:**

- [x] `api-doc-drift` runs fail-closed in `pr-checks.yml`.
- [x] `plan:artifacts:check` runs fail-closed in `pr-checks.yml` (generate-then-check; see partial note below).
- [x] `docs:paths` runs fail-closed in `pr-checks.yml` (third docs gate, added by BUG dfbbe7a16).
- [x] Drift introduced on a branch fails the PR check before merge (api-doc-drift + docs:paths; plan artifacts partial below).

git issue: 3f257ab

**Result (branch ci-docs-drift-1216, commit SHA pending at commit time):**

- Added a dedicated `docs-drift` job to `.github/workflows/pr-checks.yml` (checkout, oven-sh/setup-bun@v1 with `env.BUN_VERSION`, bun cache, `bun install --frozen-lockfile` — mirrors the existing `commit-lint` job in the same file), with three fail-closed steps (no `continue-on-error`): API doc drift, docs path drift, plan artifacts freshness.
- Correction to Problem/Evidence: `deploy.yml` runs neither gate (it runs `docs:build` only). The gates previously ran only in the local check suite (`bun run check:ci` via `ci.yml` on dev-targeted PRs).
- Local exits on a clean worktree (fresh checkout state): `docs:paths` 0 (no preamble); `scripts/check/api-doc-drift.mjs` 0 (self-generating — regenerates spec + `api.md`, diffs the tracked `docs/reference/api.md`; no preamble); `plan:artifacts:check` 1 without preamble (all six `.plan` artifacts absent), 0 after `bun run plan:artifacts` (~3s).
- Partial (honest): the six `.plan` artifacts are gitignored and untracked, so a CI checkout holds no committed baseline to diff against. The wired step therefore generates first, then checks — it verifies the generators run on the PR tree and their outputs are self-consistent, but cannot detect drift against a committed baseline. Real drift-vs-tracked-file signal is provided by `api-doc-drift` (tracked `api.md`) and `docs:paths` (tracked docs vs tracked `src/`).
- `pr-checks.yml` validated with `yaml.safe_load` and `actionlint` (exit 0). All three gates re-run locally after the edit: exit 0.
- Commit: pending (SHA recorded on branch `ci-docs-drift-1216` when committed via giwt commit-wt).
