<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: Character source plugin registry (registerCharacterSource)

**Status:** Done
**Priority:** low
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

P3 extension point (research §8): today the four import route plugins default-construct [new ChubSource()] inline (src/routes/import/remote.ts:110, thumbnail.ts:112, lorebook-source.ts:118, source-update.ts:179). Replace with a registry mirroring registerProvider/getProvider/unregisterProvider in src/generation/providers/registry.ts:37: registerCharacterSource(source) idempotent by source.id, getCharacterSource(id), listCharacterSources(), unregisterCharacterSource(id) (JSDoc test-hygiene warning — registry is process-global), plus a default-sources accessor registering built-in Chub once. Route plugins keep injected opts.sources (tests) and otherwise resolve via registry — no behaviour change. AC: routes resolve defaults through registry, injection still wins, existing suites green; registry unit tests (register/get/list, idempotent, unregister, by-id/by-host); no new provider hard-coded in route files. Context: research doc character-hosting-platforms-download-integration-plan-2026-12-17 §8 in .tmp/research; builds on P0-P2 in tree/char-sources-1217.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## Resolution

Shipped on branch `char-sources-1217`: 53e5a2b04. Size-gate splits + gate fixes in 0f06bcd3a/f5c0121ad.
