<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: Backend auto-provisioner (managed binary acquisition + backend lifecycle)

// hint: Structural and logic conflict. Both design and behavior differ.
**Status:** Done
**Priority:** high
**Effort:** Large
**Epic:** epic-first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Shipped surface — a backend registry with PATH-based detection and a preflight report. `src/services/backends/index.ts` (one file) declares `BackendId = sqlite | llama-server | sd-server | llama-swap | comfyui | vllm` and `ProvisionMode = none | self | advise`; each entry carries binaries, install root, default port, health path, install hint, provision mode and a legacy flag. `detect()` returns an open-set status (`builtin|found|missing|unavailable|disabled`) resolved through `Bun.which`; `preflight()` maps the registry to a per-backend status plus a human-readable hint. `lolo backends` prints that report with a `--json` envelope and a `--strict` non-zero exit on MISSING. ComfyUI and vLLM are advise-only — loop-lore never spawns either. The managed-binary acquisition pipeline (fetch -> verify -> seed), the registry-driven probe table, the boot preflight report, the `[generation.backends]` config section and the `backend.<id>` setup-state reachability checks are NOT shipped; that scope is listed under Post-1.0 below.

Status correction (2026-12-05): this ticket was marked `Done` while the install pipeline did not exist. Per the recorded operator decision (2026-12-04), `self` provisioning — the fetch/verify/seed acquisition of managed binaries — is post-1.0; 1.0 ships detect + advise + a clear hint. The status is therefore `Postponed`, and the acceptance criteria below are re-scoped to what actually shipped. The ticket is amended in place: no twin ticket, no new ticket, no new git issue.

**Context:**

A fresh clone boots to a working server, but image generation and local LLM serving depend on external binaries (`llama-server`, `sd-server`, optionally `llama-swap`, ComfyUI, vLLM) that `bun install` never provisions. Detection is PATH-only (`Bun.which`) and boot only warns-and-skips, so on a clean machine there is no image gen and no local LLM until an operator installs binaries manually.

What shipped is the registry and its detection/report surface. The registry lives in a single file `src/services/backends/index.ts`; the original wording — one file per backend plus a thin index per the 250-line strict gate — remains the target shape. `detect()` resolves through `Bun.which` only; the declared install root (`~/.local/bin`) is never probed, and the declared `healthPath` is never consumed — `src/services/sd-discovery.ts:41-62` keeps its own separate SD-only health table.

Constraints:
- Preflight `status` is an open set (`builtin|found|missing|unavailable|disabled`); consumers treat unknown values as degraded.
- ComfyUI is detect-and-advise only (clone the `local` fork plus `update_local.py`); no uv/venv/spawn from loop-lore.
- vLLM is an advise recipe (docker/podman); no supervisor code.
- Router-first replacement of llama-swap is a sibling concern; this ticket owns provisioning and detection only.

Alternatives considered: runtime plugin discovery, semver negotiation, and a registry migration framework are frozen out as speculative; a disk-persisted preflight cache is rejected (log + in-memory + admin route only); model bundling or auto-pull is an anti-candidate given the BYO-provider architecture.

**Related:** epic-first-run-auto-setup.md, epic-comfyui-lifecycle.md, epic-llama-swap.md, epic-local-process-swarm.md, epic-cross-platform-portability.md

**Acceptance Criteria:**

- [x] Backend registry exists with a thin index; each entry carries binaries, install root, default port, health path, install hint, provision mode and legacy flag — `src/services/backends/index.ts:8-17`, `src/services/backends/index.ts:19-80`
- [ ] Backend registry grows to one file per backend, and each entry additionally carries release source (repo + tag + asset candidates + archive + extract) and model requirement — post-1.0 with the install pipeline
- [x] `detect()` resolves a backend and returns an open-set status — `src/services/backends/index.ts:82-89`
- [ ] `detect()` also resolves against the install root (`~/.local/bin`), not PATH only — shipped `detect()` probes `Bun.which` only (`src/services/backends/index.ts:87`)
- [x] `preflight()` returns FOUND/MISSING with an open-set status plus a human-readable hint — `src/services/backends/index.ts:91-97`
- [ ] Fetch/verify/seed installs a release asset into the install root with a verified digest and an atomic rename; a digest mismatch refuses the install — post-1.0, no fetch/verify/seed code exists in `src/`
- [ ] Probe lookup is table-driven from the registry health entries (no if-chain) — `healthPath` is declared but never consumed; `src/services/sd-discovery.ts:41-62` keeps a separate table
- [ ] Boot prints FOUND/MISSING per backend, warns and hints on MISSING, and never fails boot — `src/server/start.ts` never imports the registry
- [ ] `[generation.backends]` config section exists with a generated schema (generator input fixed, never hand-edited) — the generation section has no `backends` field (`packages/core/src/config/sections/generation/section.ts:16-29`)
- [x] `lolo backends` exists with a `--json` envelope and a `--strict` non-zero exit on MISSING — `bin/lolo.ts:379-394`
- [ ] `lolo backends` dispatches `preflight`/`install`/`list` subcommands — `bin/lolo.ts:421` dispatches only the `backends` command; `install`/`list` are post-1.0
- [x] ComfyUI and vLLM remain advise-only; loop-lore never spawns either — `src/services/backends/index.ts:61-79`
- [ ] `GET /api/v1/setup/state` gains `backend.<id>` reachability checks — `setupChecks` runs exactly six checks, none of them backend reachability (`src/routes/setup/checks.ts:198-207`); the doctor report reuses the same set (`src/cli/doctor.ts:58-63`)
- [x] Unit tests cover registry shape, detect and the preflight report — `src/services/backends/index.test.ts:7-39`
- [ ] Unit tests cover digest-mismatch refusal, atomic seed rename and the probe table — post-1.0, the pipeline those tests cover does not exist
- [ ] `bun run plan:validate` is green — the plan gate still reports pre-existing missing generated artifacts, unrelated to this ticket
- [ ] Implementation complete — the acquisition pipeline is absent; that scope is Post-1.0
- [ ] Tests passing — nothing to test for the unbuilt pipeline
- [ ] Documentation updated — no pipeline documentation until the pipeline ships

## Post-1.0

- Managed-binary acquisition pipeline: fetch the release asset from the GitHub releases API with os/arch asset ordering, verify it (digest -> pinned sha256 -> checksums manifest -> refuse on mismatch), seed it (extract, chmod 755, atomic rename) into the install root.
- Bounded-fetch rules for that pipeline: 512 MiB default per backend, member caps of 4096 members / 512 MiB each, zip-slip rejected, streaming, partials deleted, over-cap aborts with `asset-too-large`; a `sha256` pin map keyed by platform with at most one entry per platform.
- Registry growth to one file per backend, with release source (repo + tag + asset candidates + archive + extract) and model requirement on each entry.
- `detect()` resolving against the install root (`~/.local/bin`) in addition to PATH.
- Registry-driven probe table (consume `healthPath` instead of the separate SD-only table) and the boot preflight report (FOUND/MISSING per backend, warn + hint on MISSING, never fail boot).
- `[generation.backends]` config section with a generated schema.
- `lolo backends` dispatching `preflight`/`install`/`list` subcommands.
- `GET /api/v1/setup/state` `backend.<id>` reachability checks.
- Unit tests for digest-mismatch refusal, atomic seed rename and the probe table.

**Resolved:** 2026-12-05 registry-driven close: git issue 233850e (registry tip: 0cf65dfce Konstantin Fedotov Auto-closed: appended .md marker marks FEAT-BACKEND-AUTO-PROVISIONER-MA)
