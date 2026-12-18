<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox endpoint and autostart config honesty

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

One config-honesty batch (M01+M02+M03 loop-lore halves) from
`.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md`. Today
`resolveHonkboxEndpoint` is config-first
(`src/integrations/honkbox/endpoint.ts:16,27-47`) and image/blender dispatch
use it, but image-edit
(`packages/assets/src/image-edit/provider-selection.ts:66-86`), the harness
profile-selector (`profile-selector.ts:578-586`) and video settle
(`video-gen-settle.ts:53-57`) read env only; boot discovery-seeding runs only
on the auto-start path and the autoStart port is never reconciled with the
provider `baseUrl`. The documented auto-start keys in
`configs/config.example.toml:264-291` include sd.cpp-era keys absent from
`HonkboxAutoStartConfig` (`packages/core/src/config/schema/auto-start.ts:194-215`),
`model` is never forwarded by the starter, and the example claims bearer auth
is "also accepted via `HONKBOX_API_KEY` in the instance env file"
(`config.example.toml:268-269`), which is false loop-lore-side (working path:
child real env, `start-honkbox.ts:84-92`).

**Context:**

X9 resolved 2026-12-18 (re-read `src/server/init-auto-start.ts:153-228`
whole): boot seeding does not seed the probe capability cache. On discovery
success it calls `upsertModelCapabilities(database, "honkbox", …)` (DB
`model_capabilities`, `:180-196`) and passes
`honkboxModelLimits(discovery.models)` as in-memory provider limits
(`:211,226`); it runs only when `honkboxCfg.enabled` and an instance started.
Contradictions X3/X4 in the consolidated plan. Honkbox-side halves are
proposed tickets H1/H2 in
`.tmp/intercom/PROPOSED-honkbox-tickets-2026-12-18.md` (M03 full shape gated
by operator decision O6).

**Acceptance Criteria:**

- [ ] M01: the three env-only readers (image-edit provider-selection, harness
      profile-selector, video settle) route through `resolveHonkboxEndpoint`
      with env kept as its fallback; env-only deployments unchanged.
- [ ] M01: the discovery-seed block runs once at boot for a configured
      non-auto-start honkbox (same DB `model_capabilities` upsert as the
      auto-start path); a mismatch between autoStart port and provider
      `baseUrl` warns by name.
- [ ] M01 AC: config-file-only honkbox (no env) is probed by profile-selector,
      used by `/imgedit`, and consulted by video settle.
- [ ] M02: dead sd.cpp keys purged from `config.example.toml`; `model` is
      wired to argv or removed from schema+example; typed
      `dataDir?`/`envFile?`/`llmBackend?` added or `extraArgs`-only documented;
      example `configPath` matches the honkbox default
      (`<data_dir>/honkbox.toml`).
- [ ] M02 AC: every documented key exists in the schema and reaches argv
      (starter test asserts).
- [ ] M03 (loop-lore half): example env-file bearer claim corrected; starting
      a keyless bearer honkbox warns with the exact remediation. Tests passing;
      documentation updated.
