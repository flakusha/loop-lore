<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: world-level global directive system prompt field

**Status:** In Progress
**Priority:** high
**Effort:** Medium

**Summary:** No world-level global directive/system_prompt field on worlds.
**Context:** Evidence .tmp/research/rpg-gap-world-notes-2026-12-20.md gap 1.2. Lane A implements worlds.system_prompt (migration 060) precedence: caller override > chat prompt_override > world directive > character_world_setup override > actor > registry. Wizard/edit UI field.
**Acceptance Criteria:** column+migration+schema regen; system section resolves world directive; worlds create/update accepts systemPrompt; tests pass.
**Caveats:** TOCTOU none; security: directive wrapped untrusted like chat override; authorization: world owner only via existing owner-gated update; parallelism: shared tree index; partial failure: migration down drops column; rollback: revert; stale state: forward migration; data races: none; idempotency: update sets value; observability: worldDirective provenance.
