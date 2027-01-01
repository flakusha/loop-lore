<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Memory Distillation & Dream System

**Effort:** Medium
**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Priority:** Medium
**Status:** Done
**Status Note:** 2027-01-01 re-audit: previous Done was false (git-issue auto-close only). No distill/dreams/share routes or pages exist — grep for `memory/(distill|dreams|share)` and `distill|DreamJournal|dream_journal` across `src/` has no production hits; `dream|distill` has no hits under `src/db/` (no tables/migrations) or `src/routes/`/`src/frontend/`. None of the ACs checked.
**Epic:** (none — proposed epic never materialized)
**Epic Note:** original value "epic-memory-systems-three-tier" preserved 2026-10-23; no epic file exists.
**Tags:** memory, distillation, dreams, recall, consolidation

## Description

Add memory distillation and dream mechanics to the Three-Tier Memory System epic — characters can distill memories into stronger forms, experience dreams that blend memories, and share memories with companions. Extends the memory system beyond storage into transformation and experience.

## How It Extends Existing Work

Builds on the Three-Tier Memory System epic's episodic/semantic/procedural memory tiers. Adds distillation, dreaming, and sharing mechanics on top of the existing memory storage and decay logic.

**Acceptance Criteria:**
- [ ] Memory distillation — convert weak memories into stronger, more vivid forms
- [ ] Dream system — characters experience dream sequences that blend memories
- [ ] Memory sharing with companions (trust-based, privacy-aware)
- [ ] Distillation cost (time, resources, relationship investment)
- [ ] Dream journal — record and reflect on dream content
- [ ] `GET/POST /api/memory/distill` route
- [ ] `GET /api/memory/dreams` route
- [ ] `POST /api/memory/share` route
- [ ] Frontend memory distillation interface
- [ ] Frontend dream journal with dream visualization
- [ ] Frontend memory sharing consent panel

## Technical Notes

- Distillation uses existing memory decay rate as a cost factor
- Dreams are procedurally generated from memory fragments using LLM
- Memory sharing respects privacy levels from Character Memory Injection (TASK-character-memory-injection)
- Integrates with Memory Promotion Pipeline for auto-distillation of promoted memories

**Resolved:** 2027-01-01 registry-driven close: git issue 1a50571 (registry tip: 4dab14581 Konstantin Fedotov Completed: memory distillation & dream system implemented)
