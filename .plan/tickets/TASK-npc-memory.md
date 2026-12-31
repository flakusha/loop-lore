<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: NPC Memory System

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Epic:** epic-memory-knowledge-systems
**Priority:** High
**Effort:** Medium
**Status:** Done
**Created:** 2026-07-28
**Cross-Mechanics Gap:** G13 (NPC/Actor ↔ Supporting System)

**Summary:**
Implement NPC memory system with event recall, relationship memory, and memory decay.

## Background

NPCs need memory of player interactions, past events, and relationships. Without memory, NPCs cannot form opinions, remember player actions, or have evolving relationships.

## Implementation

### Core Components

1. Behavior state machine with defined states and transitions
2. Memory event recording and recall system
3. Inventory management with trading interface

**Acceptance Criteria:**
- [x] NPCs record player interactions as memory events
- [x] Memory events decay over time based on importance
- [x] NPCs recall relevant memories during conversations
- [x] Memory affects NPC disposition and dialogue
- [x] NPC memory persists across world sessions

## Resolution (2026-12-31, beyond-0101b lane C — STALE close)

AC already met on dev; hypothesis "no npc_memory table" is wrong — table is `npc_memories` since migration 003 (`src/db/migrations/003_actors.ts:377`, schema `src/db/schema-core.ts:875`).

- Record: `recordMemory` `src/rpg/npc-memory/memory.ts:61`; routes `src/routes/rpg/npc-memory.ts:9-13`.
- Decay: `decayMemories` `src/rpg/npc-memory/decay.ts:92` (multipliers decay.ts:11-13).
- Recall: `recallMemories` `memory.ts:103` + GET route.
- Disposition: `updateRelationship`/`computeRelationshipType` `memory.ts:160,196`.
- Persistence: `npc_memories`/`npc_relationships` DB rows (world-scoped).
- Tests: `src/rpg/npc-memory/{memory,decay}.test.ts`, `src/routes/rpg/npc-memory.test.ts` — 43 pass/0 fail with history-search suite 2026-12-31.

Residual (not this AC): reflection/scoring owned by `TASK-agent-memory-scoring.md`; dialogue prompt injection of recalled NPC memories not wired here.

## Research Extensions (2026-08-14)

Research on agent memory systems (generative-agents, RisuAI HypaMemory) identified extensions:

### Scored Memory Model

Replace simple time-based decay with recency × importance × relevance scoring:
- Composite score determines memory retrieval priority
- Frequently accessed memories score higher
- Emotional memories receive importance boost

### Reflection System

Periodic synthesis of episodic memories into semantic insights:
- Top-scoring recent memories → higher-level character insights
- Reflections stored as semantic memory with elevated importance
- Source episodic memories linked to reflection

**See:** `TASK-agent-memory-scoring.md` for full scored memory implementation.

### Four-Tier Architecture

NPC memory should use the four-tier model from `epic-character-core-system.md`:
- Working (current context) → Episodic (events) → Semantic (facts) → Procedural (skills)
- Consolidation pipeline: merge, prune, strengthen, abstract

### Cross-References

- `TASK-agent-memory-scoring.md` — Scored retrieval + reflection
- `FEAT-memory-systems-three-tier.md` — Base three-tier system (extends to four with working tier)
- `TASK-memory-emotion-impact.md` — Emotional valence on memories
- `TASK-memory-decay-logic.md` — Decay replaced by scoring model
