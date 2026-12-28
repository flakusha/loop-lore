<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Assets decoupling burn-down

**Status:** Not Started
**Priority:** Medium
**Effort:** Large
**Epic:** epic-monorepo-package-separation
**Caveats:** generated schema artifacts must be regenerated via package scripts, never hand-edited; migrations are append-only; the ratchet maximum may only move down (or up only with this ticket linked).

**Summary:**

Execute the assets decoupling recorded in `.tmp/intercom/PLAN-arch-decisions-2026-12-27i.md` (§1 decisions #1–#3, §2 consequences) so `packages/assets` no longer imports app `src/` code, and drive the boundary ratchet down.

**Context:**

The assets boundary ratchet pins production import sites from `packages/assets` into the app tree at `MAX_APP_RELATIVE_IMPORTS = 196` (`packages/assets/src/assets-boundary-relative.test.ts:41`; re-pinned 174→192→193→195→196 through Dec 2026, FROZEN 2026-12-27 to down-only). The sibling decision ticket `TASK-assets-ratchet-195-ratify-or-schedule-decoupling.md` chose ratify-then-schedule; the operator has now decided to decouple (decision #1: "File the **assets decoupling ticket** and start the burn-down (db/schema + enums types first)"). The dominant offenders are app-relative imports of `db/schema`, `db/enums`, `config/schema`, `logger`, `routes/http-utils`, `generation`, `utils`, `crypto` (ratchet test comment, `packages/assets/src/assets-boundary-relative.test.ts:18-21`).

Decision #2 makes the burn-down a **canonical source move**, not an alias: "Canonical move: schema/enum source lives in the package; `src` imports from it"; decision #3 changes the shim order: "Explicit `exports` maps first (closes deep imports), then delete shims in waves". Consequences (§2): "golden schema fixtures regenerate, every `src/db/schema` importer re-points, ratchet counts re-measure in the same commit. Sequence: explicit exports (#3) → canonical db types (#2) → assets burn-down (#1) → core burn-down → shim deletion."

**Acceptance Criteria:**

Work phases in the recorded order:

- [ ] Phase 1 — explicit `exports` maps (#3): every touched package exposes a package-root `exports` map so deep relative imports can be closed; existing src re-export shims stay in place in this phase (deletion is the last phase)
- [ ] Phase 2 — canonical db types move (#2): schema/enum type sources live in the package (exact destination confirmed against the package-split plan at claim time) and `src` imports from the package, not vice versa
- [ ] Phase 2 — generated schema artifacts regenerated through package scripts only, never hand-edited: `db:sync-types` (`scripts/generate-db-types.ts`), `db:sync-manifest` (`scripts/generate-schema-manifest.ts`) per AGENTS.md "Database / Migrations"; golden schema oracle `src/db/migrations/fixtures/consolidated-schema-golden.json` (`src/db/consolidated-schema-equivalence.test.ts:22`) regenerated through the migration pipeline, not edited by hand
- [ ] Phase 2 — every `src/db/schema` / `src/db/enums` importer inside `packages/assets` re-pointed to the canonical package import
- [ ] Phase 3 — assets burn-down (#1): remaining offender categories (config/schema, logger, routes/http-utils, generation, utils, crypto per the ratchet comment) moved into packages or inverted so assets no longer reach `src/`; `appRelativeImports` in `packages/assets/src/assets-boundary-relative.test.ts` reports zero production offenders
- [ ] Phase 3 — ratchet re-measured and the baseline lowered in the same commit as the re-pointing; `MAX_APP_RELATIVE_IMPORTS` never raised
- [ ] Phases 4–5 (recorded sequence, outside this ticket unless claimed): core burn-down, then shim deletion in waves
- [ ] Migrations append-only throughout: no applied migration filename deleted, renamed or renumbered (AGENTS.md "Database / Migrations"); any schema change lands as a new forward `NNN_*.ts` migration

**Dependencies:**

- Sibling decision ticket: `TASK-assets-ratchet-195-ratify-or-schedule-decoupling.md` (ratified freeze-at-196; this ticket is the decoupling programme it scheduled)
- Builds on the package-split lane: `epic-monorepo-package-separation`; decision record `PLAN-arch-decisions-2026-12-27i.md` §1 #1–#3, §2; filing instruction `PLAN-landing-and-next-fixes-2026-12-28.md` E rank 5 / F Lane PROG-giwt

**Out of scope:**

- Core burn-down and shim deletion (later phases in the recorded sequence)
- Any new functionality in assets; behaviour must be unchanged (decoupling is a source-organisation move)

**Open Questions:**

- Exact canonical destination directory for the db schema/enum sources inside the package (decision #2 says "the package" without naming a path; confirm against the package-split plan / `packages/core` layout at claim time)
- Which script regenerates `consolidated-schema-golden.json` if the canonical move ever changes the dump (no dedicated `golden:*` package script exists in `package.json`; today the fixture is only consumed by `consolidated-schema-equivalence.test.ts`)
