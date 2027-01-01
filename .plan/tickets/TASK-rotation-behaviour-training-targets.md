<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Rotation behaviour training targets

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-training-finetune-datasets
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Make rotation a learned behaviour: SFT rows where the assistant asks for compaction when the token budget binds and calls history recall instead of quoting stale text, plus the long-turn eval gate that proves it.

**Context:**

Rotation is implemented on the prompt side (`TASK-chat-recommended-context-window-rotation`,
`epic-chat-context-optimization`: whole-section drops, `ContextCompactor`
summaries, recall via `provisionMemories`), and the discovery plan names S6 —
"train context rotation + history recall behaviours" — but no ticket owns the
training targets. Honkbox will report per-block prompt tokens and hashes
(`TASK-rotation-section-accounting`, honkbox issue 488c011), which is what the
export needs to label a prompt as rotated. Research:
`.tmp/research/tool-routing-rotation-gaps-2026-11-30.md` §2.

## Change

- Export mode that classifies each transcript turn by budget state (roomy,
  near-limit, binding) from the reported block tokens.

- Synthesize compaction-request examples: truncate history to the recommended
  window and require a `[Conversation Summary]` + recall call rather than a
  verbatim restatement.

- Recall-use examples: the answer needs an older fact that is no longer in the
  window, so the correct move is `ctx_search`/history recall.

- Negative classes: premature compaction (budget has room) and "restate the
  dropped text from thin air".

- Eval: fixed 50-turn script at a fixed token budget; metrics are task success,
  re-ask rate for rotated-out facts, and needless-compaction rate, each compared
  against the base model.

**Acceptance Criteria:**

- [ ] At least 200 rotation examples spanning the three budget states, plus
      both negative classes; every row carries the catalog hash and the
      rendered-prompt hash.

- [ ] No example asks for a tool outside the frozen catalog.
- [ ] Export is reproducible from a transcript fixture with a fixed seed.
- [ ] Long-turn eval reports success, re-ask rate and needless-compaction rate
      against the base model on the same fixture.

- [ ] Nothing in the prompt assembler or rotation implementation changes here.

## Out of scope

Implementing rotation (owned by `TASK-chat-recommended-context-window-rotation`),
prompt-assembler edits, model training runs, SFT trainer plumbing.

## Links

- honkbox: `.tmp/research/tool-routing-rotation-gaps-2026-11-30.md` §2.2;
  `TASK-rotation-section-accounting` (honkbox issue 488c011).

- loop-lore: `TASK-chat-recommended-context-window-rotation`,
  `TASK-DATASET-EXPORT-LAYER-SFT-DPO-IMAGE-AUDIO` (issue 64d38ce),
  `src/assistant/prompt-budget.ts`, `src/memory/{history-search,rerank}.ts`.

git issue: 90fa066

