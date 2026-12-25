<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s6-memories-notes: OpenWebUI memories/notes import (opt-in)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, memories, notes, p2, opt-in
**Summary:** Add an opt-in import path for OpenWebUI `memory` and `note` content into reviewable loop-lore artifacts/records, with explicit selection and redaction preview.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S6). Depends on S0 (reader) and S4 (folder provenance). Sample: 7 memories, 5 notes. Personal/sensitive by nature.

**Scope:**

- Opt-in extraction of `memory` and `note` rows from OpenWebUI snapshot.
- Produce reviewable import artifacts/records; preserve timestamps/source ids/provenance.
- Map memory `type` (`user/context`) to tags/metadata; store note content as plain text/markdown where possible.
- If no note entity exists in loop-lore target surface, emit markdown bundle for manual review/import.

**Non-goals:** No auto-enable; no vector memory import; no cross-user merge.

**Acceptance Criteria:**

- [ ] With explicit opt-in, sample 7 memories + 5 notes produce reviewable import artifacts/records.
- [ ] Without opt-in, zero memories/notes imported.
- [ ] Sensitive-content warning shown in manifest/report.
- [ ] Empty/duplicate records skipped by hash; provenance includes source ids and timestamps.


git issue: 7497fbd

**Sub-tasks (plan breakdown):**

- [ ] S6.1 `TASK-openwebui-memory-import-optin` - memory rows to loop-lore memory candidates.
- [ ] S6.2 `TASK-openwebui-note-import-optin` - note content extraction.

**Risks / security notes:** Personal data; prompt-injection content inside memories. Keep inert and user-reviewed.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S6)
- `src/memory/`
- S4: `TASK-openwebui-import-s4-folders-tags`
