<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Machine-readable check-gate manifest for agents

**Status:** Not Started

**Priority:** High

**Effort:** Medium

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: n/a (read-only manifest), security: the manifest must not become a second gate source that can weaken the registry, authorization: n/a, parallelism: n/a, lock/unlock lifecycle: n/a, partial failure: fall back to the current AGENTS.md prose, rollback: revert the generated artifact, stale state: regenerate on gate-table change, data races: n/a, idempotency: deterministic regeneration, observability: generation command is logged

**Summary:**

Publish the check gate table as a machine-readable manifest an agent can query, instead of making the model infer from AGENTS.md prose which `check`/`test` command fits a change. The gate table stays the single source of truth; the manifest is generated from it.

**Context:**

Verified 2026-12-03 (`.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md:17-26` and `:44-50`, `:55-56`): `package.json:14-194` carries the script surface and `giwt.toml [commands]` pins what finalize runs, but the agent-facing verification contract is hand-written AGENTS.md prose while `scripts/check-parallel.mjs`'s gate table is the real truth. The research names the failure mode: an agent runs `bun test src/` when the gate wanted the 12-worker chunk. `check:fast`/`check:default` subsets exist but are doc-discovered only, so nothing tells the model which subset fits its change. Adjacent filed tickets cover individual gate drift (`TASK-check-parallel-gates-filter.md`, `BUG-e2e-browser-baseline-gate-ignores-diff-base-while-the-covera.md`) but none exposes a queryable manifest.

**Acceptance Criteria:**

- [ ] A generated, machine-readable manifest lists each gate id, command, blocking/advisory posture, diff-scope behavior, and subset membership (`fast`/`default`/full).
- [ ] The generator reads the existing gate table (`scripts/check/parallel/gate-table.mjs`); no second hand-maintained command list; the AGENTS.md verification section points at the manifest.
- [ ] One documented query path (script or CLI subcommand) returns the command for a named gate and the recommended subset for a change shape.
- [ ] A drift check verifies the manifest still matches the gate table; generation is deterministic.
- [ ] Unit tests for the generator and the drift check; `bun run check` green.

**Status note (2026-12-31 reconcile):** stays Not Started — the adjacent persisted check-report digest + query API/CLI landed as `6d1de963a` (`feat(check): persist check report digest with query API`), but the gate-table-derived manifest, generator/drift check and AGENTS.md query-path ACs above are unbuilt. Force-finalize skipped Step 2/3 gates on `6d1de963a`; full `bun run check` not re-run on dev.\n\n## Related Files

git issue: 2b6e075

- `scripts/check/parallel/gate-table.mjs` (source of truth)
- `scripts/check-parallel.mjs`, `package.json`, `AGENTS.md` (prose to point at the manifest)

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (§1.1–1.2), `epic-harness-integration.md`