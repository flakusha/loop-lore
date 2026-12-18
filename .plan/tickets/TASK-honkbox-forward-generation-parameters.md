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

## 2026-12-18 honkbox gaps audit (M14)

- Premise partly stale: the route forwards only 6 fields
  (`image-gen-route.ts:504-509`) and dispatch hardcodes `n:1` plus model
  `"default"` (`honkbox-image-dispatch.ts:99-111`), while the mapper already
  supports sampler/scheduler/cfg/steps/seed/hires (`image-request.ts:174-202`).
- Scope now (params half): thread the already-parsed fields through both
  payloads, keeping existing clamp/drop semantics (no new validation layer).
  The `model` half is gated on operator decision O1 (validate-then-forward
  vs hide-picker vs forward-and-404) — do not implement it before O1.
- [ ] Fixture asserts translated sampler/scheduler/cfg/steps/seed on the wire.
- [ ] `n>1` is capped-by-name or persisted via M15, never silently dropped.
- [ ] (Blocked on O1) `model` forwarding per the decided policy.
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M14.
