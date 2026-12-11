<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Re-probe secret-file deny across alias-then-resolve paths

**Status:** Not Started

**Priority:** Medium

**Effort:** Research (spike)

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: symlink target may change between resolve and read, security: secret-file exclusion at a trust boundary, authorization: unchanged sandbox root, parallelism: n/a, partial failure: fail closed, rollback: research-only (no code), stale state: n/a, data races: n/a, idempotency: deterministic probe matrix, observability: probe results written to the research note

**Summary:**

Research/spike: re-probe the B1 finding that secret basename denial ran only before path resolution. Four bridge call sites now check both the raw and resolved path, so the old claim is likely stale; verify alias-then-resolve ordering before closing or restating it.

**Context:**

Verified 2026-12-03 (`.tmp/research/harness-secret-injection-scouting-2026-12-03-lolo-only.md:16-24` and recommendation 1 at `:114-118`): `src/integrations/harness/env-scrub.ts:63-91` defines exact basenames, prefixes, and suffixes; `src/integrations/harness/runtime.ts:129,160,206,237` checks `path` and `resolved` at the read/write bridges; `src/agent/api/permission-policy.ts:141` runs the pre-resolution check for auto-allow. The 2026-11-25 B1 "pre-resolution only" finding is stale to the extent those four call sites hold, but alias-then-resolve ordering was not re-probed.

**Acceptance Criteria:**

- [ ] Dated research note with a probe matrix: direct secret path, in-root symlink alias pointing at a secret-named file, and a `..` path resolving to a secret name — each at all four bridge call sites plus the auto-allow gate.
- [ ] Each row records the exact call site (`file:line`) and the observed verdict; fail-closed rows are evidence, not assumptions.
- [ ] Explicit verdict: B1 closed with current line refs, or restated as a named gap with its own follow-up ticket; no implementation in this ticket.
- [ ] No code, dependency, or config changes.

## Related Files

git issue: ae6ec2a

- `src/integrations/harness/env-scrub.ts`, `src/integrations/harness/runtime.ts`
- `src/agent/api/permission-policy.ts`

**Related:** `.tmp/research/harness-secret-injection-scouting-2026-12-03-lolo-only.md` (§1, §5.1), `epic-harness-integration.md`