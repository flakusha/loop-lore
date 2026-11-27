<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox health-check kind filter

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

metadata.ts ignores the honkbox catalog kind (Llm, Sd, ControlNet, Lora, Embedding, Vae, Stt, Tts, Ocr), so an SD-only catalog satisfies the chat health check and healthCheckDispatch reports ok for a backend that cannot serve chat. Scope: filter the health check to kind llm so chat readiness reflects an actual LLM catalog entry. Acceptance: chat health passes only with a kind-llm entry; SD-only catalog no longer reports chat ok; tests passing; docs updated.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
