<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: 0-shot aux classification of required budget and effort per request

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-aux-enrichment-pipeline
**Tags:** llm, aux-pipeline, reasoning, classifier
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Classify required thinking per request with the existing decision-model transport instead of static budget/effort config.

**Context:**

Research .tmp/research/llama-cpp-custom-params-2026-11-27.md sections 1 and 3.3 plus the operator addendum. aux-pipeline/decision-client.ts already speaks the llama.cpp PR 29818 choice/score/noul transport with a fail-closed null path on 400/501; reasoningEffort passthrough (companion ticket) provides the actuator this classifier drives.

**Acceptance Criteria:**

- [x] Behind a config flag default off: pre-dispatch, ask a choice question over effort levels (off/low/medium/high) with per-level criteria; optional score question mapped to budget bands.
- [x] On answer: set reasoningEffort (and the budget override when a score is present); on null/refusal: fall back to configured defaults silently.
- [x] The classifier call itself uses a fixed low effort and short cap so it cannot recurse expensively.
- [x] Tests with a stubbed decision transport cover choice-mapped effort, null fallback, and flag-off zero-call.
- [x] No change to the generative path while disabled.

**Status Note:** implemented worktree-only on branch `feat-aux-effort-classifier` (`src/aux-pipeline/effort-classifier.ts`, dispatch-seam wiring in `src/generation/generate-route/handler.ts`, flag `generation.effortClassifier.enabled`); the decision transport exposes no effort/token-cap fields, so the cap is the fixed short `timeoutMs` (documented in the module JSDoc). The classifier's "off" level is sent to the provider as llama.cpp's `none`; the other level names (low/medium/high) are defined by the model's chat template and an unknown name is rejected by the template.
