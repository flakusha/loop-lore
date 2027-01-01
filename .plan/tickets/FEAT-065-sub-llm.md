<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# FEAT-065-LLM: LLM Prompt Template System

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Epic:** epic-items

**Status:** Done
**Status Note:** implemented — see Resolution
**Status Note (2026-12-19, W6 SP-doc-ticket-drift):** Done status reconciled with the unchecked AC boxes — the shipped implementation is recorded under Resolution; `docs/frontend/chat/prompt-creation.md` refreshed (assembler implemented, migrations/config current).
**Priority**: high
**Tags**: generation, llm, prompts, templates
**Assignee**:
**Epic:** epic-config-templates
**Parent**: FEAT-065 (Prompt Library)

---

## Description

Extend the hardcoded `PromptAssembler` section system (`src/assistant/prompt-assembler.ts`) into a user-configurable, persistable LLM prompt template system. Users define prompt templates with variables; actors/chats can reference a template override.

### Current State

- `src/assistant/prompt-assembler.ts` — 13 hardcoded sections in `src/assistant/prompt/registry.ts`
- No user override; sections are code-fixed
- Token budget trimming drops low-priority sections when over limit

### Why Separate from Image Templates

LLM prompts are **multi-section conversational** (system + context + history). Image prompts are **single-shot descriptive** (tags/natural/JSON). Different construction logic, different variables, different limits.

---

## Scope

### Template Schema

```typescript
interface LlmPromptTemplate {
  id: string;
  ownerId: string;
  name: string;
  // Ordered sections, each with role + content + enabled flag
  sections: LlmTemplateSection[];
  variables: Record<string, string>; // default values
  detailLevel: "instant" | "balanced" | "detailed";
  isPreset: boolean; // built-in vs user-created
}

interface LlmTemplateSection {
  identifier: string; // "system", "actor-header", "lore", etc.
  role: "system" | "user" | "assistant" | "marker";
  content: string; // may contain {{variables}}
  isSystem: boolean;
  isMarker: boolean; // XML delimiter for injection resistance
  enabled: boolean;
  priority: number; // for token-budget trimming (higher = dropped first)
}
```

### Variables

| Variable              | Source                                  | Example                       |
| --------------------- | --------------------------------------- | ----------------------------- |
| `{{charName}}`        | actors.display_name                     | "Aria"                        |
| `{{charDescription}}` | actors.description                      | "A skilled elven archer..."   |
| `{{userDescription}}` | user persona / actors (user)            | "A weary traveler"            |
| `{{chatHistory}}`     | messages (latest N)                     | "Aria: Hello!\nUser: Hi"      |
| `{{sceneSummary}}`    | chats.world_id → location_states        | "Forest clearing at dusk"     |
| `{{loreEntries}}`     | actor_lore_entries + world_lore_entries | "The ancient pact..."         |
| `{{memories}}`        | actor_memories (semantic)               | "- Fought dragon"             |
| `{{postHistory}}`     | actors.post_history_instructions        | "Always respond in character" |
| `{{examples}}`        | actors.mes_example                      | "Aria: _draws bow_"           |

### Preset Library (built-in)

| Preset      | Use Case         | Sections                                                         |
| ----------- | ---------------- | ---------------------------------------------------------------- |
| `roleplay`  | Character chat   | system, actor-header, lore, memory, post-history, chat-history   |
| `assistant` | Assistant mode   | system (ASSISTANT_SYSTEM_PROMPT), user-persona, chat-history     |
| `story-gm`  | RPG turn         | system, actor-header, story-context, recent-events, chat-history |
| `code`      | Code gen         | system (code instructions), chat-history                         |
| `creative`  | Creative writing | system, actor-header, examples, chat-history                     |

### API

- [x] `POST /api/templates/llm` — create template
- [x] `GET /api/templates/llm` — list (owner + presets)
- [x] `GET /api/templates/llm/:id` — retrieve
- [x] `PATCH /api/templates/llm/:id` — update
- [x] `DELETE /api/templates/llm/:id` — delete
- [x] `POST /api/templates/llm/:id/render` — render with context (actorId, chatId)

### Wiring

- [x] `actors.settings.prompt_template_id` — per-actor override
- [x] `chats.settings.prompt_template_id` — per-chat override
- [x] `PromptAssembler.assemble()` checks for template override before using hardcoded sections

---

## Linked Epics

- `epic-items.md`

## Acceptance Criteria

- [x] User can create LLM prompt template with ordered sections + variables

- [x] Template renders with `{{variables}}` substituted from actor/chat context
- [x] Actor override (`actors.settings.prompt_template_id`) takes precedence over hardcoded sections
- [x] Chat override (`chats.settings.prompt_template_id`) takes precedence over actor
- [x] 5 built-in presets available
- [x] Token budget trimming respects section `priority`
- [x] Unit tests: template CRUD, render, variable substitution, override resolution

## Resolution

Implemented on `tree/feat-065-prompt-library`:

- `prompt_templates` table (modality-discriminated JSON `payload`) +
  `chats.prompt_template_id` override column (migration parts/013).
- `src/generation/template-service.ts` — CRUD + `resolveTemplateDef`
  (preset → owned row) + `resolveLlmTemplateOverrideId` (chat column →
  actor `settings.prompt_template_id`).
- 5 LLM presets in `src/assistant/prompt/presets.ts` (`preset-roleplay`,
  `preset-assistant`, `preset-story-gm`, `preset-code`, `preset-creative`).
- `src/assistant/prompt/template-render.ts` — `assembleWithTemplate` /
  `assembleFromTemplate`: ordered sections (linked builtin builders or
  static content with `{{variable}}` substitution), priority-based budget
  trimming. Wired into `PromptAssembler.assemble()`.
- REST: `/api/templates` CRUD + presets + `/apply` (renders against live
  actor/chat context) + `/import` + `/export`; validation in
  `src/validation/schemas/templates.ts`.
- UI: Templates tab in the user settings modal (browse, create, edit,
  copy-preset, delete, JSON pack import/export).
- Tests: `template-service.test.ts`, `template-render.test.ts`,
  `routes/templates/templates.test.ts`.

---

## Notes

### Files to Touch

- `src/db/migrations/0XX_prompt_templates.ts` — new table
- `src/db/schema-generation.ts` — table types
- `src/generation/template-service.ts` — CRUD + render (new)
- `src/routes/templates.ts` — API routes (new)
- `src/assistant/prompt-assembler.ts` — override check
- `src/assistant/prompt/registry.ts` — preset definitions
- `src/validation/schemas.ts` — request validation

### Reference

- `docs/frontend/chat/prompt-creation.md` — assembly order, section details
- `docs/spec/integrations/llm-serving.md` — prompt template structure (SillyTavern-inspired)
- `src/generation/prompt-templates.ts` — image template pattern to mirror
