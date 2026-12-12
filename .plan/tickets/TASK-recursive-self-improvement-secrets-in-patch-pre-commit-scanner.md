<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Secrets-in-Patch Pre-Commit Scanner

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)

**Status:** In Progress
**Status Note:** Commit-gate wiring landed branch-local harness-lolo-commit-scan: POST /api/v1/agent/commit secret-scans + size-caps the worktree patch vs HEAD before commit-wt; unreadable patch fails closed (503). Latency AC still unmeasured.
**Priority:** High
**Effort:** Low
**Type:** Feature Task / Security
**Tags:** agent, sandbox, secrets, pre-commit, security
**Epic:** epic-recursive-self-improvement

Pre-commit hook scanning agent patches for secrets (`.credentials.env`, `*.pem`, AWS keys, GitHub PATs); rejects commit on hit — Part D constraint made executable.

## Core Features

- `src/agent/api/secret-scan.ts` — scans unified diff against patterns: AWS `AKIA…`, `ghp_/gho_/github_pat_`, PEM blocks, `.credentials.env` paths, high-entropy long tokens; returns file + line hits.
- Blocking gate in agent commit path (#8) before `giwt commit-wt`; also runnable as standalone `bun run` script.
- Allowlist for test fixtures (explicit paths only).

## Acceptance Criteria

- [x] Patch with AWS key, GitHub PAT, or PEM block rejected with file + line cited (`scanPatchForSecrets` `src/agent/api/secret-scan.ts:88`, cited via `formatHit` `scripts/secret-scan.ts`; scanner tests + CLI tests green)
- [ ] Clean patches pass with <100ms added latency on 100KB diff (clean-patch pass covered by route tests `src/agent/api/commit.test.ts`; latency unmeasured)
- [ ] No false positive on repo test fixtures (allowlist covers them)
- [x] Unit tests per pattern + adversarial cases (split-lines, base64-wrapped) (scanner `src/agent/api/secret-scan.test.ts` shipped; CLI `scripts/secret-scan.test.ts` 10 pass)

## Status Notes

Delivered shapes: the scanner module (`src/agent/api/secret-scan.ts`, patterns AWS/GitHub/PEM/credentials-path/entropy with two-line split detection and allowlist) already shipped on dev; this lane adds the standalone CLI residual — `scripts/secret-scan.ts` (file args or stdin, `--allowlist` path substrings, exit 1 on hits) with `scripts/secret-scan.test.ts` (10 pass ×3). Commit-gate wiring (harness-lolo-commit-scan): the commit route reads the worktree patch vs HEAD bounded (over-cap refuses, never truncates), scans via `scanPatchForSecrets`, and refuses 422 with file+line hits before pinned giwt runs; an unreadable patch is a 503 fail-closed. `maxPatchBytes` (default 1,000,000) and `secretScanAllowlist` are route opts; `readStagedDiff` is the test seam. Latency AC not measured here. Commit sha: see `.tmp/intercom/FIXED-rsi-secrets-cli-2026-11-29.md`.

## Files

- `src/agent/api/secret-scan.ts` — new
- `src/agent/api/secret-scan.test.ts` — new
- `src/agent/api/commit.ts` — gate commit on scan (extends #8)

## Notes / Verification

- Depends on #8 (commit path to gate).
- Stdlib regex only; no new dep. Skipped entropy ML, add when regex measurably misses.


git issue: b17107c
