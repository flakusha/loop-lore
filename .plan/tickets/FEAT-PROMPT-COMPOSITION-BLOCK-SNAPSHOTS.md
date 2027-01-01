<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->
# FEAT: Prompt composition block snapshots

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)
**Effort:** (none captured)

**Status:** Not Started
**Priority:** medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

## Summary

Saved-agent / prompt version history: snapshot composed prompt blocks on save and restore them round-trip.

## Acceptance Criteria

- [ ] `prompt_versions` table via `src/db` migration (version id, agent/preset id, composed blocks, created-at); generated schema artifacts updated.
- [ ] Snapshot on save in `src/assistant/prompt/presets.ts`: every save writes an immutable version, never an in-place overwrite.
- [ ] Restore UI in `src/frontend/alpine/`: list versions for an agent/prompt and restore the selected snapshot into the editor.
- [ ] Tests for save/restore round-trip (blocks and order preserved) plus authorization on version read/restore.

## Related

- `src/assistant/prompt/presets.ts`, `src/frontend/alpine/`, `src/db` migrations
- Cross-link asset/publication versioning tickets; versioned snapshots share the same shape. No separate ticket for this slice.

Imported from git issue 93b8889.

git issue: 93b8889
