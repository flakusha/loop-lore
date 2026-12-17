<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: JWT env-only knob moves into AuthConfig (no behavior change)

**Status:** Done
**Priority:** low
**Effort:** Small
**Caveats:** security, config drift

**Summary:**

Move the env-only JWT knob into the typed AuthConfig surface, with no behavior change: values, defaults, and validation output stay identical; only the configuration home changes.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (JWT env-only knob to AuthConfig, no behavior change) citing FOLLOWUPS-intercom-1216.md + FOLLOWUPS-research-1216.md (PLAN S3). Interview defaults Q1a/Q2a/Q5a batch applies (FOLLOWUPS-hier-1216.md header).

**Acceptance Criteria:**

- [x] JWT knob read from AuthConfig (single typed home); env-only read path removed
- [x] No behavior change: same defaults, same validation, same effective values for existing env configs
- [x] Tests assert parity of effective AuthConfig JWT values before/after
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated


git issue: f2286d7

## Resolution

Landed in worktree `tree/next-wave-1217` (branch `next-wave-1217`, uncommitted):

- `AUTH_JWT_ISSUER` now maps to the typed `auth.jwtIssuer` field (`AuthConfig`, default `""`) in `packages/core/src/config/sections/auth.ts` + `packages/core/src/config/schema-class/env-map.ts`; `src/auth/jwt.ts` no longer reads `process.env`, taking `issuer` through `SignJwtOpts`/`VerifyJwtOpts` supplied from `AuthConfig` by every production caller (`middleware/auth/authenticate.ts`, `middleware/auth/token.ts`, `routes/sessions-switch.ts`, `routes/auth/verify.ts`, `routes/auth/session.ts`).
- No behavior change: empty/unset keeps legacy mode (no `iss` stamped, no issuer check), a non-empty value binds and enforces `iss` exactly as before.
- Regenerated schema artifacts: `schemas/config.auth.schema.json`, `schemas/env.schema.json`, `schemas/env-map.snapshot.json`, `schemas/loop-lore-config.schema.json`, `schemas/loop-lore-config.toml.schema.json`.
- Docs updated: `docs/ops/tls-auth-operator-notes.md`, `docs/ops/secure-startup.md`.
- Verification: 202 pass / 0 fail targeted tests (12 files); 721 pass / 0 fail core config suite (41 files); `typecheck:backend` + `typecheck:core` clean; dprint, ESLint and markdownlint clean on changed files.
