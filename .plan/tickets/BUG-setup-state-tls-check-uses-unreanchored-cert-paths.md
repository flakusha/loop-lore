<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: setup state TLS check uses unreanchored cert paths

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Epic:** epic-first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Summary

The setup-state TLS check stats the raw configured key/cert paths (`src/routes/setup/checks.ts:118-123`) while runtime provisioning re-anchors `${DATA_DIR}` paths onto the per-instance state dir (`packages/core/src/config/cert.ts:53-63`, `instance-path.ts:44-51`). When instance dir differs from the frozen DATA_DIR, the check reports `tls ok:false` even though HTTPS is up.

**Context:**
Audit `.tmp/research/tls-startup-audit-2026-11-22.md` §2 (TLS readiness false negative), citing `CHANGELOG.md:43`. `TASK-setup-state-endpoint-get-api-v1-setup-state-checks-id-ok-hin.md` is Done and explicitly documents read-only `existsSync` on the raw path (:57-63), so the false negative is unowned. `TASK-instance-path-hygiene-close-f18-h4-h5.md` covers slug/system_config/permission-queue isolation, not setup checks.

## Scope

- Resolve the key/cert paths through the same reanchoring helper used at provisioning time, without generating files.
- Keep the check read-only and side-effect free; preserve stable check id `tls` and the response shape.
- Fix the `tls: false` case explicitly (report a coherent result, do not stat).
- Add a regression test with a config whose DATA_DIR differs from the instance dir.

## Acceptance Criteria

- [x] Check reports `tls ok:true` for certs that exist only under the reanchored instance dir.
- [x] False negative from the raw-path stat is gone; no false positive for genuinely missing certs.
- [x] Response shape and check id unchanged; endpoint remains admin-gated and read-only.
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

## Verification

- `bun test src/routes/setup`
- `bun run typecheck`

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

## Resolution

Already fixed on dev.

- `src/routes/setup/checks.ts:171-188` — `tlsCheck` treats unset/`false` as `ok:true`, resolves key/cert via `resolveInstanceDir(process.env, config.server)` + `resolveInstancePath` (same re-anchoring contract as provisioning in `packages/core/src/config/cert.ts:87-90`), and only calls `fs.existsSync` (read-only, no generation). Check id `tls` and response shape unchanged.
- `packages/core/src/config/instance-path.ts:30-51` — re-anchors relative and frozen-`DATA_DIR` paths onto the runtime instance dir; absolute paths pass through verbatim.
- Tests: `src/routes/setup/checks.test.ts:60-143` (instance-dir certs ok; frozen-DATA_DIR-only certs rejected; absolute paths verbatim; unset/false ok), `routes.test.ts`; 120 pass / 0 fail combined targeted run recorded in `.tmp/intercom/FIXED-1230-A-security.md`.
