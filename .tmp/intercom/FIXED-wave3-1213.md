# FIXED-wave3-1213

Six fixes verified in `tree/wave3-1213` after the final edits (2026-12-13), plus a concrete decision on #23.

## #11 — migration body changes were undetectable

Root cause: `assertMigrationsNotStale` compared only `kysely_migration.name`, so a shipped migration whose `up`/`down` body changed still passed the boot guard. Fix: sha256 (`Bun.CryptoHasher`) over the two function bodies, stored in a lazily added `hash` column; the guard reports `changed[]` alongside `missing[]` and `runMigrations` backfills every applied hash after a successful migrator run. The guard's redundant PRAGMA/ALTER path was removed (the backfill owns the column), so the guard stays read-only and works on old DBs via a name-only fallback.

Regression tests: a wrong stored hash is rejected by migration name; a real `runMigrations` backfill matches `migrationHash()`.

## #15 — timeout drain could reject unhandled or hang

Root cause: on the kill path the partial-output drain promise had no rejection handler, and `clearTimeout(giveUpTimer)` ran before the exit race — a stream error escaped as an unhandled rejection and a child that never exited hung the tool call. Fix: `.catch` logs via `getLogger().child(...)` (import added) and returns empty output; the give-up timer is cleared only after the exit race.

Regression test: erred stdout/stderr streams plus a never-settling `exited` promise assert a bounded timeout result with empty output.

## #20 — anonymous CSRF cookie minted on every safe request

Root cause: with no session/userId, `decideCsrf` bound tokens to `anonymous::<requestId>`; each request minted a fresh cookie whose binding could never verify on a later request. Fix: issuance returns `cookieToIssue: null` without a stable session/solo binding; the verify fallback stays only for legacy tokens. Stale unit, integration and plugin tests that asserted anonymous issuance were updated.

Regression tests: no `csrf_token` Set-Cookie without a stable binding; session-bound issuance and verification still pass.

## #22 — mesh intel trust lookup as an origin oracle

Root cause: push/pull resolved peer trust before checking the PSK proof, so an unauthenticated caller could separate trusted from unknown origins by status/body. Fix: `verifyIntelProof` runs before `authorizeMeshPeer` on both routes.

Regression tests: trusted and unknown origins with the same bad proof return identical 400 responses on push and pull.

## #23 — `src/api/error-codes.ts`: explicitly rejected for deletion (keep)

Evidence: `CODE_TO_STATUS` is an exhaustive ErrorCode -> HTTP status registry consumed by `src/api/error-codes.test.ts`; the module re-exports `ErrorCode` used by `src/frontend/alpine/chat-send.ts:18`; `.plan/epics/epic-error-envelope.md` requires this canonical registry. `src/frontend/api/fetch-client.ts` decodes wire envelopes (`decodeApiError`/`ApiError`) but defines neither codes nor statuses, so it cannot replace the registry. Local `ApiErrorBody` shapes in chat-send.ts and admin-provider-wizard/api.ts are envelope parsers, not code registries; rewriting them is a separate envelope migration, not this item. Module and test remain intact — no half-finished refactor.

## #4 — SW runtime-cached a retired `/components/` prefix

Root cause: `RUNTIME_CACHE_PREFIXES` still listed `/components/`, so the SW cache-first path cached assets under a route prefix that was removed (same stale-allowlist drift as the earlier build-id fix). Fix: drop the prefix from `src/frontend/pwa/sw-strategy.ts:90`; no new abstraction.

Regression test: `sw-strategy.test.ts` asserts the prefix is absent and `isShellAssetPath("/components/widget.html",)` is false.

## #21 — first re-fire after restart re-ran the handler

Root cause: the table backend's `get()` is a synchronous fast path that only kicks off a background hydrate on a miss, so `beforeHandle` observed `null` on the first post-restart arrival and ran the handler again; only the second arrival replayed. Fix: add `getAsync()` to `IdempotencyBackendApi` (memory resolves its synchronous lookup; table awaits the de-duplicated in-flight hydrate then re-checks the cache). `beforeHandle` keeps synchronous `get()` for fast/in-flight decisions and awaits `getAsync()` only on a cold table miss; replay/conflict handling is shared. No blanket retries or swallowing timeouts.

Regression tests: a fresh backend over the same persisted store replays on the first `getAsync()`; the Elysia integration test uses a fresh factory (fresh local cache, same DB) and asserts the first post-restart re-fire returns the persisted body/header with the handler run count unchanged.

## Verification (observed, after final edits)

### First wave (#11, #15, #20, #22, #23)

- `bun test src/db/migrate.test.ts src/db/migrations.test.ts`: 112 pass / 0 fail (2 files)
- `bun test src/harness/external-tools-spawn.test.ts src/harness/external-tools.test.ts`: 33 pass / 0 fail (2 files)
- `bun test src/middleware/csrf.test.ts src/middleware/csrf.integration.test.ts src/middleware/csrf-plugin.coverage.test.ts`: 103 pass / 0 fail (3 files)
- `bun test src/routes/honeypot-intel.test.ts src/honeypot/intel.test.ts`: 19 pass / 0 fail (2 files)
- `bun test src/api/error-codes.test.ts src/frontend/alpine/chat-send.test.ts src/frontend/api/fetch-client.test.ts`: 51 pass / 0 fail (3 files)
- `bun run typecheck:backend`: PASS (`tsgo --noEmit`, exit 0)
- `bunx dprint check`: PASS (exit 0)
- `bunx eslint` on the 10 changed files: No issues found
- `bun run size:check`: PASS (exit 0)

First-wave targeted total: 318 pass / 0 fail across 12 files.

### Second wave (#4, #21)

- `bun test src/frontend/pwa/sw-strategy.test.ts`: 25 pass / 0 fail (1 file)
- `bun test src/middleware/idempotency.test.ts src/middleware/idempotency-memory.test.ts src/middleware/idempotency-table.test.ts src/middleware/idempotency-table.integration.test.ts src/middleware/idempotency.integration.test.ts src/middleware/idempotency-utils.test.ts`: 64 pass / 0 fail (6 files)
- `bun test src/routes/actor-items/service.test.ts`: 18 pass / 0 fail (1 file)
- `bun run typecheck:backend`: PASS (`tsgo --noEmit`, exit 0)
- `bun run typecheck:frontend`: PASS (`tsgo --noEmit`, exit 0)
- `bunx dprint check`: PASS (exit 0)
- `bunx eslint` on the 8 changed files: No issues found
- `bun run size:check`: PASS (exit 0)

Second-wave targeted total: 107 pass / 0 fail across 8 files. No finalize/land/push/tag; dev checkout untouched.
