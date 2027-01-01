<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: 2026-12-31 full post-landing actualization record

**Status:** Done
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU: skipped finalize gates means dev-level full-check evidence is absent. Security: C2 static routes bypass `handleGatedRequest` for allowlisted hashed assets only; scratch prune dry-run default + `--yes` guard. Authorization: agent-scope gates on worktree status/check-report routes; admin.system on backend preflight. Parallelism: n/a. Lock/unlock lifecycle: scratch run manifest claim/list/release. Partial failure: fail-soft static-route build and explicit not-found digest reads. Rollback: revert landing commits. Stale state: TtlCache lazy expiry + sweep. Data races: single-process cache assumption (C5 deferred). Idempotency: digest spool uses bounded atomic replace. Observability: cache stats, check-report digest query, doctor probes.

**Summary:**

File-as-Done record for 2026-12-31 shipped slices that had no dedicated ticket, with landing SHA evidence and skipped-gate caveat.

**Context:**

Reconciled against dev `c23ffc3ac40e296977e65b29a6ef5524b51ebc2b` after 11 force-linear finalizations (`FIXED-finalize-next-1231e.md`) plus the earlier gate-landed TUI/headers/SPDX wave. Steps 2-3 checks/tests were skipped on forced finalizations; targeted suites and narrow gates were green in each lane FIXED note, but full `bun run check`, coverage-floor and jscpd ratchet were NOT verified on dev.

**Acceptance Criteria:**

- [x] Cache layer C1-C4 (shared `TtlCache` migrate idempotency/discovery, conditional JSON weak ETag, Bun static routes for hashed assets, Vary coherence) — landed `2b578a10e`, `017937c46`, `e4dc00ec4`, `945a28317`; branch full check 64 pass / 0 fail / 1 advisory (`FIXED-cache-layer-2026-12-31.md`).
- [x] Auto-started ComfyUI/sd.cpp image providers, OpenSCAD prop route, admin backend preflight + dead ComfyUI KV removal — landed `747bd8837`, `3b038f59c`, `2f8b3562f`.
- [x] Persisted check-report digest + `lolo harness check report` and `GET /api/v1/agent/check/report` — landed `6d1de963a`.
- [x] Read-only worktree status/preflight routes + CLI, `lolo harness doctor` readiness probes, run-scoped scratch manifest/prune CLI — landed `0ab6cd95a`, `7e8f76c31`, `bf6104323`, `b6744bf29`.
- [x] Opt-in default-off `ll_cosine_topk` Rust batch cosine (ABI 0.5.0) — landed `80340dbff`; **caveat:** 512-row speedup 1.36x < 2x gate, so the `cosine` Cargo feature is intentionally outside default; native path requires `--features cosine` release build.
- [x] TTS prompt cap and Honkbox TTS voices/chat picker (`2728a703d`, `54559b91a`), spoiler-free branch reads (`a363f1932`), markdown SSE payload mode + TUI live rows (`924a9e6d3`, `73167e04b`, `f4b01559f`), TUI h1b/h3->h5/arg-autofill/c2/residual/game-state/voice-note/RAG commands (`88e32e66c`, `89d5ea7e5`, `07116bd78`, `9f957da9`, `039fac78c`, `7e1df19f9`, `85ee9d832`, `c59863e19`, `2b62b2d0c`).
- [ ] Full `bun run check` + coverage-floor gate on dev for all force-landed worktrees: skipped by operator force-finalize; run before claiming gate parity.
