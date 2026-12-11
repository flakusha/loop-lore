<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Secrets-in-Patch Pre-Commit Scanner

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)

**Status:** In Progress
**Status Note:** Scanner module + standalone CLI shipped worktree-only; commit-gate wiring (#8) still open.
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
- [ ] Clean patches pass with <100ms added latency on 100KB diff
- [ ] No false positive on repo test fixtures (allowlist covers them)
- [x] Unit tests per pattern + adversarial cases (split-lines, base64-wrapped) (scanner `src/agent/api/secret-scan.test.ts` shipped; CLI `scripts/secret-scan.test.ts` 10 pass)

## Status Notes

Delivered shapes: the scanner module (`src/agent/api/secret-scan.ts`, patterns AWS/GitHub/PEM/credentials-path/entropy with two-line split detection and allowlist) already shipped on dev; this lane adds the standalone CLI residual — `scripts/secret-scan.ts` (file args or stdin, `--allowlist` path substrings, exit 1 on hits) with `scripts/secret-scan.test.ts` (10 pass ×3). The blocking gate in the agent commit path (#8) remains open (upstream #8 not implemented); latency AC not measured here. Commit sha: see `.tmp/intercom/FIXED-rsi-secrets-cli-2026-11-29.md`.

## Files

- `src/agent/api/secret-scan.ts` — new
- `src/agent/api/secret-scan.test.ts` — new
- `src/agent/api/commit.ts` — gate commit on scan (extends #8)

## Notes / Verification

- Depends on #8 (commit path to gate).
- Stdlib regex only; no new dep. Skipped entropy ML, add when regex measurably misses.


git issue: b17107c
