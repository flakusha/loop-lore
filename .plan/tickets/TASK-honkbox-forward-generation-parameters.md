<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox forward generation parameters

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-image-video-scenario-studio
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

runHonkboxArtifactDelivery sends only prompt, n, size, output_format, negative_prompt; the inline path via generateOpenAI drops the same set. Honkbox accepts model, sampler, scheduler, cfg_scale, seed, output_compression, controlnet fields, loras, and ImageGenOptions already carries seed, steps, cfgScale, samplerName, lora, model. Artifacts therefore render on server defaults regardless of what the user picked. Scope: forward the carried options through both payloads, rejecting invalid values before send. Acceptance: both paths forward model, seed, steps, cfg_scale, sampler, scheduler, loras; tests passing; docs updated.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
