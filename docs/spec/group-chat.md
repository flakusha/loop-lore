<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Group Chat Runtime

Status: Shipped runtime primitives; specification scoped to mention parsing and
turn selection.

This spec covers the runtime pieces under `src/group-chat/` and the group-mode
path in `src/turning/turn-strategies.ts`. It intentionally does not cover
world/channel invites or chat lifecycle/moderation transitions (see Boundary
pointers).

## Shipped

- **Mention tokens** — `src/group-chat/mention-parser.ts` builds every parse
  from `MENTION_TOKEN_PATTERN` (`(?<!\w)@([A-Za-z0-9_-]+)`). `parseMentions`
  returns each match as `{ raw, name, start, end }`; the lookbehind ignores an
  `@` preceded by a word character (for example an email address), and a token
  ends at the first non-word character so multi-word display names are matched
  from their first token.
- **Mention resolution** — `resolveMention` in
  `src/group-chat/mention-parser.ts` rejects an empty name, matches display names
  case-insensitively with exact match first, then sorts participants by
  `actorId` and accepts a prefix match only when exactly one participant
  matches. Zero matches or an ambiguous prefix return `null` for the caller to
  surface disambiguation.
- **Mention extraction** — `extractMentionedActorIds` in
  `src/group-chat/mention-parser.ts` parses all mentions, resolves each through
  `resolveMention`, drops unresolved ones, and returns distinct actor IDs in
  first-seen order.
- **Additional parser helpers** — the same file ships `parseInitiativeFlag`
  (strips a leading `>>` initiative prefix), `detectPassToken` (trailing
  `[PASS]`, whitespace- and case-tolerant), `stripLeadingMention` (strips one
  leading `@name` addressing prefix while leaving `@asset:` tokens alone), and
  `parseAssetMentions` / `stripAssetMentions` for `@asset:<id>` attachment
  tokens.
- **Turn selector gates** — `selectNextGroupActor` in
  `src/group-chat/turn-selector.ts` returns `null` unless the chat type is
  `group` and returns `null` when `checkPaused` reads `isPaused: true` from the
  chat's `story_state` JSON. It loads chat participants joined to actors whose
  `agent_type` is not `none`, then excludes users, muted actors (`isMuted`
  against `muted_until`), and actors impersonated in the current scope
  (`fetchImpersonatedActorIds`: same world/location/timeline, or the chat when
  world-less). If no AI participant remains it returns `null`.
- **Mention override and cooldown parity** — when `userMessage` mentions one or
  more eligible participants, `selectNextGroupActor` removes mentioned actors
  currently in skip cooldown (`fetchSkipCooldowns`) and returns the first
  remaining mention. If every mentioned actor is cooling down, the override
  falls through to the normal strategy path so cooldown filtering remains
  consistent.
- **Strategy handoff** — after the mention override, `selectNextGroupActor`
  gathers recent actor IDs from the last five messages, consults the classifier
  only for strategies that opt in (`undefined`, `quest_driven`, `hybrid`,
  `ai_selector`) when config is provided, returns `null` on an `ai_selector`
  `STOP` pick, and otherwise delegates to `TurnManager.selectNextActor` with a
  group context (`chatMode: "group"`, recent actors, optional classifier pick).
- **Group-mode hybrid strategy** — `hybridSelect` in
  `src/turning/turn-strategies.ts` branches on `context.chatMode === "group"`.
  It first honours `mentionedActorId` when that actor is a participant and is
  not the previous speaker, then a valid non-repeating classifier pick, then
  talkativity-weighted random selection with a `+3` weight boost for actors in
  `recentActorIds`. The previous speaker is skipped when alternatives exist.
  `STRATEGY_MAP` registers `hybridSelect` for `TurnStrategy.Hybrid`.
- **Barrel exports** — `src/group-chat/index.ts` is the module's public barrel
  and exports `selectNextGroupActor`, `TurnSelectorOptions`,
  `extractMentionedActorIds`, `ParsedMention`, `parseInitiativeFlag`,
  `parseMentions`, and `resolveMention`.

## Boundary pointers

- `epic-world-chat-channels-invites` owns world/channel membership, invites,
  and channel routing; those are out of scope for this spec.
- `epic-chat-lifecycle-moderation` owns chat pause/resume, lifecycle, and
  moderation transitions; this spec documents the pause check inside turn
  selection only, not the lifecycle owner's surface.
- Harness IRC builds on this mention-routing and turn-selection surface
  (`.plan/epics/epic-harness-integration.md` §17); the IRC transport and mailbox
  are planned separately.

## Open

- `TASK-group-chat-mention-routing` — original tracking ticket for this
  surface; current worktree ticket status is `Done` and the shipped parser
  behavior above is present.
- `TASK-group-chat-turn-orchestration` — original tracking ticket for this
  surface; current worktree ticket status is `Done` and the shipped selector /
  strategy behavior above is present.
- No open runtime implementation gap is recorded for these two tickets in
  `epic-group-chat.md`; new behavior gaps should be filed as new tickets.