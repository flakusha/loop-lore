<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox model metadata role hints

**Status:** In Progress
**Priority:** medium
**Effort:** Small
**Epic:** epic-platform-integrations
**Tags:** honkbox, models
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Honkbox catalog entries already carry model kind, nested input/output modality and context length, but loop-lore role selection still resolves only from DB overrides, config assignments and rankings. Add a read-only mapping from a honkbox model record to selection hints for the admin role picker. Hints never switch roles or providers automatically.

**Scope:**

- Add one pure helper that maps `HonkboxModelRecord` (`src/integrations/honkbox/models.ts:47-60`) to candidate role hints (chat/vision/embeddings/tool-calling and a context-size hint) for display/ranking input only.
- Keep input and output modality separate; an unnamed side stays unnamed. Unknown kinds/modalities and missing fields degrade to no hint; the helper never throws or warns.
- Do not change `resolveModelRole` / `resolveAllModelRoles` (`src/admin/model-roles.ts:163-253`), the generation dispatch path, or `honkboxModelLimits` output.
- Export the helper from `src/integrations/honkbox/index.ts` alongside the existing model exports, or document a direct import from `models.ts` if the barrel stays untouched.

**Context:**

Filed from the 2026-12-05 honkbox integration gap handoff (`.tmp/research/honkbox-integration-actionable-gaps-2026-12-05.md` item 3). Boot discovery now seeds nested modalities into `model_capabilities` (`src/server/init-auto-start.ts:184-193`, `.tmp/intercom/FIXED-discover-honkbox-models-1205.md:7`), and `models.test.ts:210-241` pins the modality parse. No consumer maps those fields to role-selection hints: `src/admin/model-roles.ts:163-236` has no metadata input. `.tmp/intercom/FIXED-hb-gapclosure-review-1204.md:93` records the same residual. This ticket is the hints-only follow-up, not a redo of discovery.

**Out of scope:** model downloader, catalog search UI, automatic role reassignment, provider/config changes, honkbox-side edits.

**Acceptance Criteria:**

- [x] Pure mapping helper exists with tests using honkbox-shaped records; absent/malformed fields produce empty hints and no throw.
- [x] Kind and nested input/output modality drive hints without flattening the two sides; unknown values are carried or ignored, never fabricated.
- [x] No diff in `src/admin/model-roles.ts`, generation dispatch or `honkboxModelLimits` (byte-identical output pinned by an existing test).
- [x] Focused honkbox and model-role suites pass; no live network call.

**Evidence (worktree `honkbox-conformance-1216`, dev `5c626ed7b`):**

- `honkboxModelRoleHints` added at `src/integrations/honkbox/models.ts`
  (after `honkboxModelLimits`), exported from
  `src/integrations/honkbox/index.ts` with `HonkboxModelRoleHints`.
- Derivation: `chat` from `kind === "llm"`, `embeddings` from
  `kind === "embedding"`, `vision` only from `modality.input` naming
  `"image"` (image *output*, e.g. kind `sd`, yields no vision hint —
  sides never flattened), `contextLength` passed through unbucketed
  when finite and positive.
- Tool-calling: the parsed record carries no tool metadata field, so
  no tool-calling hint is derived (AC2: never fabricated). Revisit if
  honkbox advertises per-model tool support on `/v1/models` and the
  parser grows a field for it.
- Five direct tests in `src/integrations/honkbox/models.test.ts`
  (`honkboxModelRoleHints` describe) pin derivation, side-separation,
  unknown-kind degradation and malformed-record no-throw behavior.
- Diff touches only `models.ts`, `index.ts`, `models.test.ts`;
  `src/admin/model-roles.ts` and dispatch untouched; the byte-identical
  `honkboxModelLimits` pin (`models.test.ts:126-127`) still passes.
- Verification: `bun test src/integrations/honkbox` 266 pass / 0 fail
  (18 files); `bun test src/admin/model-roles.test.ts
  src/routes/admin/model-roles.test.ts` 28 pass / 0 fail;
  `bun run typecheck:backend` PASS; eslint + dprint clean on changed
  files. Commit SHA in the lane report (appended post-commit).

## 2026-12-18 honkbox gaps audit (M06)

- X2: the evidence above records no tool-calling field on the parsed record,
  so no tools hint exists yet. Honkbox advertises flat `tool_calling` plus
  nested capabilities (`api-types/.../models.rs:103-135,169-197`); loop-lore's
  record/parser drops them (`models.ts:47-60,101-126`) and the false comment
  at `models.ts:214-215` must be fixed.
- Scope (parse first, UI second, same ticket): parse `tool_calling` (plus
  nested `capabilities.{chat,embeddings,vision}`) into the record, add a
  `tools` hint to `honkboxModelRoleHints`, then display-only picker hints.
  Never auto-switch roles. Verify scanned entries emit the field.
- [x] `tool_calling:true` yields a tools hint; `false`/absent yields none.
- [ ] Picker renders the hint; role resolution output is byte-identical.
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M06.

## 2026-12-19 implementation (M06 parse half)

- `src/integrations/honkbox/models.ts` parses per-model `tool_calling`
  plus nested `capabilities.{chat,embeddings,vision}` into the record and
  emits a display-only `tools` role hint; stale comment at `:214-215`
  fixed. Role resolution output unchanged (hint only, never auto-switch).
- Unticked: picker rendering of the hint (no picker consumer wired; the
  hint is available on the parsed record for a future display-only UI).
- Verification: `models.test.ts` (`tool_calling` true/false/absent) in the
  607-pass combined sweep; `typecheck:backend` exit 0.
