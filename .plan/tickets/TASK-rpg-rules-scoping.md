<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: RPG rules — 1.0.0 scoping

**Status:** Done
**Priority:** medium
**Effort:** Small
**Type:** Task
**Tags:** rpg, rules, ruleset, chat, 1-0-0, scoping
**Epic:** epic-rpg-patterns.md
**Caveats:** Security: rule enforcement runs server-side; a chat message must never be able to grant itself a rule bypass. Authorization: per-world rule toggles are world-scoped and inherit the world's permission model — a user who cannot write the world cannot flip its rules. Parallelism: rule evaluation is read-only over world config plus character state. Partial failure: an unresolvable rule set must fail closed on enforcement (deny) and open on narration, never the reverse. Rollback: rules are data (world flags + a rule table), so a bad rule set is reverted by config, not by code. Stale state: the world rule flags are read per request; a cached rule decision must not outlive the world config version. Observability: denials are logged through the existing world-gate path (`src/rpg/service/world-gate.ts`).
git issue: d088a37

**Module path:** `src/rpg/ruleset.ts` (default ruleset module; aliases `src/rpg/rulesets.ts`, `src/rpg/rulesets/index.ts`, `src/rpg/rules.ts`, `src/rpg/default-ruleset.ts`).

**Summary:**

Scoping ticket for the "rpg chat rule systems and rule enforcement" desirable item, now folded into the 1.0.0 release scope. The per-world mechanic flags and the D&D-style math already ship; what is missing for 1.0.0 is a single named ruleset with enforcement stated in one place. This ticket scopes that slice — it does not build the ruleset engine.

**Context:**

Current state on dev (verified read-only at the worktree base):

- RPG mechanics exist and are per-world gated: `src/routes/worlds/world-rpg-flags.ts:7-8` (one master switch `rpg_enabled` plus one flag per mechanic — `rpg_dice`, `rpg_checks`, `rpg_combat`, `rpg_xp`, `rpg_loot`, `rpg_quests`, `rpg_skills`), `:24-25` (flag type), `:45-46` and `:68-69` (defaults derive from the master switch), `:78-79` (per-flag override).
- The columns are shipped: `src/db/migrations/002_worlds.ts:174-186` (`rpg_enabled`, `rpg_dice`, `requires_stats`), mirrored in `src/db/schema-manifest.ts:3301-3313`.
- Rule enforcement in chat exists but is explicit-command only: `src/rpg/service/world-gate.ts:183-186` — "D1-A: manual-only battle triggers — combat starts solely via explicit `/battle start` / `/attack`; no classifier auto-starts a battle. TODO(D1-C): classification-based battle start with world/chat ruleset applied". The gate entry point is `checkCommandMechanic` (`src/rpg/service/world-gate.ts:197-206`), fail-open when no world context.
- The D&D-style math is shipped: `src/rpg/stats/types.ts:7` ("Uses standard D&D 5e stat rules: modifier = floor((stat - 10) / 2)"), with dice, combat, crafting, quests and achievements modules under `src/rpg/`.
- The content surfaces are shipped but their epic is stale: `src/routes/rpg/index.ts` and `src/routes/quests/index.ts` exist, while `epic-rpg-content-systems.md` still reads `Not Started`.

"Done" for 1.0.0 means:

1. One named ruleset is shipped as the 1.0.0 default ("D&D 5e-lite"): stat allocation with the shipped modifier rule, a d20 roll with the shipped difficulty/reroll semantics, and a skill check per world.
2. A world opts in via the existing flags (`rpg_enabled` + per-mechanic flags); a world with `rpg_enabled = 0` gets no rule prompts and no dice — the current behavior.
3. Rule enforcement in chat stays manual-trigger only (`/battle`, `/attack`, explicit check commands). The classifier auto-trigger is explicitly out of 1.0.0 (the `TODO(D1-C)` in `src/rpg/service/world-gate.ts:185` stays open).
4. The ruleset is data-driven from one module, so a second ruleset is a data addition, not a code fork.

Explicit non-goals:

- Classification-based auto-triggering of battles or checks (`TODO(D1-C)`), and the interaction-cleanup work of `TODO(D2-B)` (`src/rpg/service/world-gate.ts:189-190`).
- Shareable campaign links, versioned world snapshots and player/GM roles — that is the separate persistent-GM feature in `TASK-ruleset-module-abstraction-plus-campaign-links-and-snapshots.md`, which stays post-1.0.0.
- Rule authoring UX (a visual editor), and a bespoke non-D&D rules system.
- Any change to the shipped stat/dice math beyond exposing it as the named default ruleset.

Non-duplication rationale — existing tickets checked and why they do not cover this:

- `TASK-ruleset-module-abstraction-plus-campaign-links-and-snapshots.md` (Not Started): the closest name-match, but its scope is the persistent-GM metaapp pattern (read-only campaign links, versioned snapshots, player/GM roles) — a different, larger feature that does not state the 1.0.0 chat-rules slice. It is listed here as deliberately excluded (see non-goals).
- `epic-rpg-patterns.md` (Not Started, "Toggle pattern for per-world RPG mechanics", `epic-rpg-patterns.md:9`): the owning epic for per-world rule toggles — the pattern, not the 1.0.0 cut.
- `epic-rpg-content-systems.md` (Not Started): quests / achievements / RPG chat content; its status is stale against shipped routes but it is not the rules-system scope.
- `epic-rpg-core-wiring.md` (In Progress) and `epic-rpg-progression.md` (Not Started): wiring and progression, not rule definition/enforcement.
- `epic-mechanics-governance.md` (Not Started): per-world config, control levels, plugin API and the Admin/GM UI — governance surfaces, not the rule set itself.
- `TASK-quest-log.md` (In Progress), `TASK-backlog-rpg-mechanics-opt-in-gating-priority.md` (Not Started), `TASK-rpg-nsfw-services-add-config-level-opt-in-gate.md` (Not Started): individual mechanics/opt-in gates, no ruleset scope statement.
- `TASK-world-requires-stats-flag-and-point-budget-config.md` (Done): ships the `requires_stats` flag — done, no scope left.
- `TASK-g5-unified-dice-runtime-layer.md` (Not Started / `4ee33a1`): owns the unified dice runtime; this ticket only declares the rules-as-data dice-check contract on top of it.

**Acceptance Criteria:**

- [ ] The 1.0.0 default ruleset is named and documented, and it resolves to the shipped math (`src/rpg/stats/types.ts:7` modifier rule, the shipped d20 roll and difficulty/reroll semantics) — no new math.
- [ ] The ruleset lives in one module with data-driven entries, so a second ruleset is a data addition; the module path is recorded in this ticket.
- [ ] A world with `rpg_enabled = 0` produces no dice, no checks and no rule prompts; a world with the flag on gets the default ruleset. Both are covered by tests against `src/routes/worlds/world-rpg-flags.ts`.
- [ ] Chat rule enforcement stays manual-trigger only, and `TODO(D1-C)` / `TODO(D2-B)` in `src/rpg/service/world-gate.ts:185-190` are explicitly marked post-1.0.0.
- [ ] The release notes state which rules 1.0.0 enforces (stats, d20 rolls, skill checks, explicit battle triggers) and that no auto-triggered battles exist.
- [ ] `TASK-ruleset-module-abstraction-plus-campaign-links-and-snapshots.md` is referenced from this ticket as explicitly post-1.0.0, so the two scopes are not confused.
- [ ] The ruleset exposes a rules-as-data dice-check contract (check id, stat/skill ref, d20 + difficulty + reroll semantics) reusing `TASK-g5-unified-dice-runtime-layer` (`4ee33a1`) instead of a second dice runtime; record the reused module path in this ticket.