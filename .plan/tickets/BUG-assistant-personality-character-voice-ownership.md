<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: Character-voice persona can render another user's private card

**Status:** Done

**Priority:** High

**Effort:** Small

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: binding may change between write and compose, security: cross-user disclosure at prompt assembly, authorization: actor visibility/ownership, parallelism: n/a, partial failure: fall back to server-default voice, rollback: revert the guard, stale state: n/a, data races: n/a, idempotency: pure render, observability: existing drift advisory unchanged

**Summary:**

`renderCharacter` selects an actor row by id with no ownership or visibility check, so a private character card bound as the GM voice can be worn by a principal who cannot read that card.

**Context:**

Verified 2026-12-03 (`.tmp/research/harness-app-integration-2026-12-03-lolo-only.md:74-80`) and by direct source read: `src/assistant/personality/composer.ts:168-182` queries `actors` by `id` only and emits `display_name/description/personality/scenario`; asset reads use visibility OR-ownership filters instead. The binding lives in `chats.gm_config[PERSONALITY_CONFIG_KEY]` (`:88-102`); no personality write path was found that gates on actor ownership. Neighbors `TASK-character-as-assistant-pick-character-as-gm.md` and `TASK-assistant-personality-composer-integration.md` own the feature, not its authorization.

**Acceptance Criteria:**

- [ ] `renderCharacter` (or the binding-write seam) checks actor visibility/ownership with the existing access helper and returns null/server-default for an unauthorized actor.
- [ ] A foreign private card never contributes name/description/personality/scenario to the composed prompt.
- [ ] Unit tests: owned card, public shared card, foreign private card, missing actor; assert the exact emitted block.
- [ ] `bun run check` green.

## Related Files

git issue: 567fe0f

- `src/assistant/personality/composer.ts` (`renderCharacter`)
- `src/assets/service/read.ts` (visibility-filter precedent), `src/routes/actor-access.ts`

**Resolution:** Already fixed on dev by landing 078993a4c.
**Related:** `.tmp/research/harness-app-integration-2026-12-03-lolo-only.md` (§3), `epic-harness-integration.md`