<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s5-presets-persona: OpenWebUI model presets/prompts/persona mapping

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, prompts, models, persona, p1
**Summary:** Import non-secret OpenWebUI model presets and prompt templates into loop-lore metadata/template surfaces, with conservative optional persona mapping and strict secret/path redaction.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S5). Depends on S0 (reader/redaction). Sample: 9 model preset rows, prompt/prompt_history schema present (empty in sample), folder/chat system prompts, ad-hoc GGUF/local model ids.

**Scope:**

- Map `model` presets to non-secret import records/metadata (name, base_model_id provenance, allowlisted sampling params).
- Map `prompt`/`prompt_history` command templates to loop-lore prompt template/slash-template surfaces where compatible.
- Optional owner persona/profile mapping (display name/avatar if local/imported) with explicit user choice; never auto-create auth user.
- Touchpoints: `src/db/schema.ts` (`prompt_templates`), `src/prompts/*`, `src/personas/service.ts`, `src/models/*` (metadata only).

**Non-goals:** No provider credentials/API keys; no OAuth; no automatic enablement of external model endpoints; no executable tool import.

**Acceptance Criteria:**

- [ ] 9 model preset rows can be converted to non-secret import records with no credential fields.
- [ ] Prompt template records (when present) map `command/name/content` deterministically.
- [ ] No imported record contains `api_key`, `password`, token, or raw local-home path.
- [ ] Allowlisted sampling params only (`temperature,top_p,top_k,min_p,frequency_penalty`); backend-specific keys (`num_gpu,keep_alive,custom_params`) kept only as redacted provenance JSON when needed.
- [ ] Ad-hoc GGUF/local path model ids store basename/label only; full local path redacted.

git issue: 0d94497

- [ ] Imported system prompts/templates treated as inert data (not privileged config) and require explicit user review before activation.

**Sub-tasks (plan breakdown):**

- [ ] S5.1 `TASK-openwebui-model-preset-metadata-import` - allowlisted model preset mapping.
- [ ] S5.2 `TASK-openwebui-prompt-template-import` - prompt/command template mapping.
- [ ] S5.3 `TASK-openwebui-persona-mapping` - optional owner persona/profile mapping (non-auth).

**Risks / security notes:** Prompt templates can contain prompt-injection instructions; treat as data, not privileged system config. Secret leakage via config-adjacent fields.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S5)
- `src/prompts/registry.ts`
- `src/personas/service.ts`
- `src/db/schema.ts`
