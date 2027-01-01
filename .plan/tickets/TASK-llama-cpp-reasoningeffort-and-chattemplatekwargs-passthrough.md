<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: llama.cpp reasoningEffort and chatTemplateKwargs passthrough

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-llama-swap
**Tags:** llm, llama-swap, reasoning
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Pass the llama.cpp thinking-level knob through the generation providers instead of only the numeric token budget.

**Context:**

Research .tmp/research/llama-cpp-custom-params-2026-11-27.md sections 1-1.2. GenerateRequest already carries reasoningBudget (mapped to reasoning_budget) but has no reasoningEffort or chatTemplateKwargs; per-request effort today is only possible via llama-swap setParamsByID config, never from loop-lore. Upstream: per-request reasoning_effort and chat_template_kwargs in /v1/chat/completions, chat_template_kwargs.reasoning_effort in vLLM, think in Ollama.

**Acceptance Criteria:**

- [ ] GenerateRequest gains reasoningEffort?: string and chatTemplateKwargs?: Record<string, unknown>.
- [ ] openai-compatible buildBody maps them to reasoning_effort and chat_template_kwargs; undefined emits no key.
- [ ] ollama-native maps reasoningEffort to think.
- [ ] Anthropic STANDARD_KEYS gains both keys so they never leak verbatim into the body.
- [ ] provider-request.ts threads both fields through from input.
- [ ] Tests cover body mapping, undefined-omission, think mapping, and Anthropic exclusion.
- [ ] No behavior change for any request that leaves both unset.
