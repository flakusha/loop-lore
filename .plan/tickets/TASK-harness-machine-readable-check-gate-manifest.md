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

- [x] A generated, machine-readable manifest lists each gate id, command, blocking/advisory posture, diff-scope behavior, and subset membership (`fast`/`default`/full).
- [x] The generator reads the existing gate table (`scripts/check/parallel/gate-table.mjs`); no second hand-maintained command list; the AGENTS.md verification section points at the manifest.
- [x] One documented query path (script or CLI subcommand) returns the command for a named gate and the recommended subset for a change shape.
- [x] A drift check verifies the manifest still matches the gate table; generation is deterministic.
- [ ] Unit tests for the generator and the drift check; `bun run check` green. (Unit tests landed 2027-01-01; full `bun run check` is the finalize-gate run, not run in-lane.)

**Status note (2026-12-31 reconcile):** stays Not Started — the adjacent persisted check-report digest + query API/CLI landed as `6d1de963a` (`feat(check): persist check report digest with query API`), but the gate-table-derived manifest, generator/drift check and AGENTS.md query-path ACs above are unbuilt. Force-finalize skipped Step 2/3 gates on `6d1de963a`; full `bun run check` not re-run on dev.\n\n**Status note (2027-01-01, lane beyond-0101b-A):** ACs 1–4 landed (see ## Resolution (2027-01-01)); only the bundled full-`bun run check` AC remains, verified at finalize. Ticket stays In Progress until then.

## Resolution (2027-01-01)

Reconciled as PARTIAL→implemented in lane beyond-0101b-A. A name/posture-only manifest already existed (`scripts/check/parallel/gate-manifest.mjs`, `bun run check:gates`, with projection tests); the missing AC surface is now landed:

- `gate-manifest.mjs`: each entry now carries `command` (the declared gate-table command; `null` for `NOOP_OK` toolchain placeholders replaced per-run in `gates.mjs`), `diffScope` (`diff` only for `e2e - browser (baseline)`, the one declared gate `gates.mjs` narrows under `--diff-base`; `full` otherwise), and `subsets` derived live from the `check:fast` (`--gates` list) / `check:default` (`--skip-gates` list) package scripts — no second hand-kept list. Query path: `--gate <name>` (unknown gate exits 1 listing available gates) and `--subset fast|default|full`.
- `gate-manifest.test.ts`: new drift tests pin command mirroring (incl. placeholder→null), subset derivation against the live package scripts, diff-scope exclusivity, and the CLI query paths. Targeted run: manifest + adapter suites 18 pass / 0 fail.
- `AGENTS.md` Verification section now points at `bun run check:gates [-- --gate/--subset …]`.

Residual: the bundled "`bun run check` green" AC stays unticked per repo precedent (hook-contract ticket) — full check + 80% floor are verified by the finalize gate, not in-lane. Runtime-registered gates (test chunks, jscpd, weave) remain excluded from the manifest by design (documented in the generator header).## Related Files

git issue: 2b6e075

- `scripts/check/parallel/gate-table.mjs` (source of truth)
- `scripts/check-parallel.mjs`, `package.json`, `AGENTS.md` (prose to point at the manifest)

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (§1.1–1.2), `epic-harness-integration.md`