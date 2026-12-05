<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox health-check kind filter

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

metadata.ts ignores the honkbox catalog kind (Llm, Sd, ControlNet, Lora, Embedding, Vae, Stt, Tts, Ocr), so an SD-only catalog satisfies the chat health check and healthCheckDispatch reports ok for a backend that cannot serve chat. Scope: filter the health check to kind llm so chat readiness reflects an actual LLM catalog entry. Acceptance: chat health passes only with a kind-llm entry; SD-only catalog no longer reports chat ok; tests passing; docs updated.

**Context:**

Why: honkbox model catalog entries carry a kind (llm, sd, controlnet, lora, embedding, vae, stt, tts, ocr), but chat readiness only checked that a provider was reachable and had models - so an SD-only honkbox box reported chat-ready and the setup-state checks passed even though the instance cannot serve a single chat completion. Constraints: the raw connectivity health signal (status, latency, hasUnhealthyProviders, federation/health routes) must stay unchanged; only chat-readiness surfaces get the kind filter; non-honkbox providers (OpenAI-style listings without a per-entry kind) must behave exactly as before, so entries without a reported kind are assumed LLM-capable - the filter only fails listings that positively report non-LLM kinds. Alternatives considered: deriving chat capability from modality.output (rejected - Stt/Embedding also emit text, so it is not a chat signal); adding a typed kind field to ModelInfo in src/generation/providers/types.ts (rejected - that file is owned by in-flight lanes kv-cache-telemetry-tail and llama-effort-passthrough; the advisory raw passthrough already carries the honkbox kind).

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
