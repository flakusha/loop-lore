<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Effective config secret pattern misses Pass fields

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-security-sandboxing
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

SECRET_KEY_PATTERN in src/admin/config-keys.ts matches password but not imapPass/smtpPass, so the effective-config export can leak abbreviated values. Use a precise pattern (pass\b or explicit imap.?pass|smtp.?pass) and add a regression test; avoid bare pass, which false-positives idempotency.bypassHeader.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated

## Resolution

2026-12-19 bookkeeping close of an already-shipped fix (no code change); claim re-verified against dev.

- `src/admin/config-keys.ts:15-16` `SECRET_KEY_PATTERN` includes `pass\b|token|api.?key` (so `imapPass`/`smtpPass`/`pass` match).
- `src/admin/config-keys.test.ts:60` asserts `imapPass`/`smtpPass`/`pass` are secret; `:66` asserts `bypassHeader`/`IDEMPOTENCY_BYPASS_HEADER` are not.
- Targeted test run: `bun test src/admin/config-keys.test.ts` passes (11 pass in the combined run).
- "Documentation updated" is left unticked: no documentation change was evidenced.
