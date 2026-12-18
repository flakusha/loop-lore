<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: ControlNet request path for honkbox and ComfyUI image

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-reference-conditioned-generation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Scope: comfyui-honkbox image path gains controlnet slug plus base64 control PNG plus strength in (0,1]; half-spec rejected client-side. AC: 501 stubs fall back to unconditioned graph. No server dep; ControlNet triple already shipped honkbox-side.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## 2026-12-18 honkbox gaps audit (M22, verify-first slice)

- No `controlnet` fields exist in `image-request.ts` or
  `honkbox-image-dispatch.ts`; the ticket's "triple already shipped"
  premise is unverified live (consolidated plan M22, carried-forward list).
- First slice (before wiring): confirm the exact honkbox ControlNet field
  names against a live/captured document. Only then map the loop-lore
  ControlNet input, reject half-spec client-side, and fall back to the
  unconditioned graph on 501. Depends on M14 plumbing.
- [ ] Exact honkbox field names recorded with evidence (live probe or
      captured fixture).
- [ ] Conditioned request renders honkbox-side; 501 path is named.
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M22.
