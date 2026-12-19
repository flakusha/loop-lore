<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# FEAT: Avatar & Expression System

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Priority:** medium
**Effort:** Large
**Epic:** epic-character-core-system
**Caveats:** stale state (client emotion fallback must not override a server-resolved scoped avatar); observability (scope/variant decisions should be loggable); backward compatibility (rows without scope keep today behaviour).

## Summary

Avatar & expression system: emotion-reactive portraits, emotion avatar batch generation, avatar editing model. From Epic 26 + ECE (Epic 35).

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## Related

- `epic-emotion-avatar-message-binding.md` — per-message/chat emotion-avatar binding (render model)
- `TASK-emotion-avatar-message-binding.md` — persist `messages.emotion` + per-message render
- `TASK-emotions-avatar-edit-model.md` — emotion variant generation (done)

- `epic-avatar-media-and-scoped-variants.md` — animated media + world-scoped avatar variants (2026-12-19)
- `TASK-variant-manager-world-scope-ui.md` (V10) and `TASK-emotion-avatars-generate-from-description.md` (S7) extend the expression/variant surface

