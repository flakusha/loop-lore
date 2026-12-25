<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Matting via honkbox as first choice

**Status:** In Progress
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-avatar-alpha-vn-layering
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Scope: resolveMattingProvider first choice, current factory order as fallback; PNG in and out (non-PNG input converted, non-PNG output rejected), unconfigured matting answers 400. Depends: honkbox T5 background-removal op.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] `resolveMattingProvider` prefers honkbox in `auto` once the cached probe advertises the matting sidecar, then comfy → rembg → http
- [x] An explicit backend always wins
- [x] PNG in and out: non-PNG input is converted with sharp, non-PNG output is rejected
- [x] Unconfigured matting answers 400 (`badRequestResponse("Matting is not configured (generation.matting)")`)
- [x] An unprobed honkbox is probed at selection time (today it stays the last resort in `auto`)

## 2026-11-25 reconciliation

Shipped: `resolveMattingProvider` auto-prefers honkbox when the cached probe
advertises the matting sidecar, then comfy → rembg → http, with an explicit
backend always winning (`src/generation/matting/factory.ts:204-247`); PNG in
and out is enforced at `src/generation/matting/honkbox-provider.ts:94-143`
(non-PNG input is converted with sharp, non-PNG output rejected). The HTTP
error contract in scope is shipped as 400, not 501: unconfigured matting
answers `badRequestResponse("Matting is not configured (generation.matting)")`
(`packages/assets/src/assets/matting-routes.ts:178-179`, asserted at
`packages/assets/src/assets/matting-routes.test.ts:201-208`).


## 2026-11-29 reconciliation

Residual: an honkbox nobody probed (an external instance no boot probe covers)
is not yet known capable, so `auto` puts it last instead of first
(`src/generation/matting/factory.ts:241-244`); a lazy probe at selection time
is still open.

## 2026-11-27 reachability addendum

- The T5-op premise is stale; the blocker moved to reachability (verified 2026-11-27): the factory reads only env `HONKBOX_BASE_URL`, not the config-file provider entry; it uses a cached probe only and never probes, so honkbox is picked only if another component probed first; and the matting `backend` enum has no `"honkbox"` value, so only `"auto"` can select it. Scope the remaining work to: probe once + read the config-file provider entry + add `"honkbox"` to the matting backend enum. Index/md drift noted (index open vs md In Progress) reconciles post-merge.

## 2026-12-18 honkbox gaps audit (M19)

- `resolveMattingProvider` peeks only at the cached probe
  (`factory.ts:212-213`); the last AC above (probe at selection time) is the
  remaining work. The matting enum + config endpoint have since shipped
  (`generation.ts:67`, `factory.ts:78-91`).
- Scope: cold cache + configured endpoint → one awaited
  `getHonkboxCapabilities` (shared TTL) before ordering. Value partly gated
  by M01 (endpoint must resolve a config-file honkbox —
  `TASK-honkbox-endpoint-and-autostart-config-honesty.md`).
- [x] Unprobed honkbox with a configured endpoint is probed at selection
      time and ordered first when capable (AC above, M19).
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M19.

## 2026-12-19 implementation (M19 last AC)

- `resolveMattingProvider` (auto mode) probes an unprobed honkbox at
  selection time via the shared cached `getHonkboxCapabilities` when an
  endpoint is configured, then orders honkbox first when capable
  (`src/generation/matting/factory.ts`); threaded through
  `resolveHonkboxEndpoint` so config-file-only honkbox counts.
- Both probe-at-selection ACs ticked (ticket AC + M19 audit AC).
- Verification: `factory.test.ts` (unprobed+configured → probed once,
  shared TTL) in the combined targeted sweep; `typecheck:backend` exit 0.
