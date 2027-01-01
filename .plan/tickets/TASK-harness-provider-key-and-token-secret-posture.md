<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Decide provider-key config and token-in-argv secret posture

**Status:** Not Started

**Priority:** Medium

**Effort:** Research (spike)

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: n/a, security: secret exposure in config files and process argv, authorization: admin/user read edges, parallelism: n/a, partial failure: keep the current posture until decided, rollback: research-only (no code), stale state: n/a, data races: n/a, idempotency: one decision record, observability: decision recorded in the research note

**Summary:**

Research/spike: decide the open B2/B3 secret postures — provider-key config files missing from the secret-file deny list, and the bearer token passed in `lolo --token` argv. Each is a small diff; the decision, not the implementation, is the deliverable.

**Context:**

Verified 2026-12-03 (`.tmp/research/harness-secret-injection-scouting-2026-12-03-lolo-only.md:28-31` and recommendation 2 at `:114-120`): B2 = provider-key config files are not on the deny list in `src/integrations/harness/env-scrub.ts:63-91`; B3 = bearer token in `lolo --token` argv. BYOK keys are plaintext in `users.settings` (`src/integrations/secrets.ts:37`), redacted only at the admin read edge (`src/routes/admin/users.ts:160`). B4 (two spawn sites inheriting the full server env) is excluded here: `TASK-harness-per-thread-principal-and-secret-mount.md` already owns secret mounting.

**Acceptance Criteria:**

- [ ] A dated decision record with one row per posture (B2, B3): exact `file:line` evidence, options, chosen posture (add to deny list / env instead of argv / documented accepted risk), and a one-line change estimate.
- [ ] The record states that B4 is owned by the per-thread principal + secret mount ticket, so this ticket does not duplicate it.
- [ ] No code, dependency, or config changes; implementation follows in a separate ticket per accepted posture.

## Related Files

git issue: 64adc8d

- `src/integrations/harness/env-scrub.ts` (deny list)
- `src/integrations/secrets.ts`, `src/routes/admin/users.ts`, `bin/lolo.ts` (token argv)

**Related:** `.tmp/research/harness-secret-injection-scouting-2026-12-03-lolo-only.md` (§1, §5.2), `TASK-harness-per-thread-principal-and-secret-mount.md`, `epic-harness-integration.md`