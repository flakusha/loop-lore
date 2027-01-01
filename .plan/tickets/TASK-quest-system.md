<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Quest System Implementation

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Epic:** epic-rpg-mechanics
**Priority:** High
**Effort:** Large
**Status:** In Progress
**Status Note:** 2026-12-26 reconcile (dev @af2cc666a): core shipped — quest service + routes (`src/rpg/quests/`, `src/routes/quests/`), Tasks list below mostly ticked; nw1226a quest unlocks/import remap `19343462c` (via `44c5e533d`) overlaps. Remaining unchecked below (side quests, prerequisites, story end conditions, chains, stat/inventory/skill/achievement connections, UI) stays open — `Connect quests to achievements` AC unverified, not closed by that landing.

## Summary

Implement comprehensive quest system with main quests, side quests, connection to other systems, and story end conditions.

## Quest Types

### Main Quests

- Primary story arc quests
- Sequential progression
- Major story milestones
- Critical path quests

### Side Quests

- Optional quests
- Parallel progression
- World-building quests
- Character development quests

### Connection to Other Systems

- Link quests to character stats
- Link quests to inventory/items
- Link quests to skills/abilities
- Link quests to achievements
- Link quests to world state

### Story End Conditions

- Quest completion (success)
- Quest failure (conditions not met)
- Party death (all members dead)
- Time limit exceeded
- Player choice (abandon)
- Story branch (alternative path)

## Design

### Quest Structure

```typescript
interface Quest {
  id: string;
  type: "main" | "side" | "daily" | "weekly";
  title: string;
  description: string;
  objectives: QuestObjective[];
  rewards: QuestReward[];
  prerequisites: QuestPrerequisite[];
  timeLimit?: number; // seconds
  status: open
  storyEndCondition: StoryEndCondition;
}

interface QuestObjective {
  id: string;
  type: "kill" | "collect" | "talk" | "explore" | "craft" | "custom";
  target: string;
  count: number;
  current: number;
  completed: boolean;
}

interface StoryEndCondition {
  type: "success" | "failure" | "party_dead" | "time_limit" | "abandoned" | "branch";
  conditions: Record<string, unknown>;
  consequences: QuestConsequence[];
}
```

### Quest State Machine

```mermaid
flowchart TD
    QS["Quest States"]
    QS --> A["available<br/>quest can be accepted"]
    QS --> AC["active<br/>quest is in progress"]
    QS --> CO["completed<br/>quest successfully finished"]
    QS --> FA["failed<br/>quest failed (conditions not met)"]
    QS --> AB["abandoned<br/>quest abandoned by player"]
    QS --> EX["expired<br/>quest time limit exceeded"]
```

### Quest Chains

```typescript
interface QuestChain {
  id: string;
  name: string;
  quests: string[]; // ordered quest IDs
  currentIndex: number;
  status: open
}
```

## Tasks

- [x] Design quest data model
- [x] Implement quest state machine
- [x] Implement main quest system
- [ ] Implement side quest system
- [x] Implement quest objectives tracking
- [x] Implement quest rewards
- [ ] Implement quest prerequisites
- [ ] Implement story end conditions
- [ ] Implement quest chains
- [ ] Connect quests to character stats
- [ ] Connect quests to inventory
- [ ] Connect quests to skills
- [ ] Connect quests to achievements
- [ ] Implement quest UI components
- [x] Write tests for quest system

## Files

- `src/rpg/quests/service.ts` — quest service (✅ created)
- `src/rpg/quests/index.ts` — public API (✅ created)
- `src/rpg/quests/service.test.ts` — tests (✅ created)
- `src/rpg/quest-chains.ts` — quest chains (TODO)
- `src/routes/quests.ts` — quest API (TODO)
- `src/frontend/rpg/quests/` — quest UI (TODO)
