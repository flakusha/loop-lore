<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s11-other-chat-apps: Other chat app import normalizers (P3)

**Status:** Not Started
**Priority:** low
**Effort:** Large
**Epic:** epic-chat-app-import
**Tags:** import, chat, normalizer, p3, kobold, jan, risuai, characterai, chub, agnaistic
**Summary:** Add P3 normalizer-plugin support for other chat application export formats (KoboldLite/KoboldCPP, Jan, RisuAI, Character.AI chat exports, Chub chat exports, Agnaistic/other common JSON/JSONL formats), disjoint from OpenWebUI S1/S2.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S0-S10 cover OpenWebUI). User direction: "P3 can be other chat applications' support" - extend import scope beyond OpenWebUI to common chat app export formats. Loop-lore already supports loop-lore JSON and SillyTavern JSONL (`src/chat/import/normalizer.ts`); this slice generalizes via normalizer plugins without entangling OpenWebUI-specific DB/snapshot logic.

**Scope:**

- Define a small normalizer-plugin contract (detect + parse -> `ImportedChat`/`ImportedMessage`) so new app formats register without growing a monolithic switch.
- Add format normalizers (incremental, fixture-driven) for: KoboldLite/KoboldCPP exports, Jan exports, RisuAI exports, Character.AI chat exports, Chub chat exports, Agnaistic/other common JSON/JSONL chat exports.
- Each normalizer: strict shape detection, active-path/linear message selection where branching exists, timestamp/role mapping, provenance/warning on lossy fields.
- Reuse existing import route/service caps (10MB/5000 messages) and warning surface.

**Non-goals:** No OpenWebUI DB/WAL/source-reader work (S0/S2). No live API scraping/auth for Character.AI/Chub. No secret import. No attachment download beyond safe local file references present in export payloads. No tool-call replay.

**Acceptance Criteria:**

- [ ] Normalizer plugin/registry contract exists and S1 (OpenWebUI JSON) + existing loop-lore/ST normalizers remain behavior-compatible.
- [ ] At least one fixture-backed normalizer lands per named app family (KoboldLite/KoboldCPP, Jan, RisuAI, Character.AI export, Chub chat export, Agnaistic/common JSON/JSONL) or a documented "unsupported variant" fixture when format is ambiguous.
- [ ] Detection is strict (no false positives against loop-lore/SillyTavern/OpenWebUI formats).
- [ ] Lossy/unsupported fields (tool calls, images, system metadata, branches) surface as warnings, not crashes.
- [ ] No network fetches or credential handling; imports operate on user-provided export files only.

git issue: b0c6ecb

- [ ] Timestamps/roles normalized to loop-lore import contract; message order deterministic.

**Sub-tasks (plan breakdown):**

- [ ] S11.1 `TASK-chat-import-normalizer-plugin-contract` - detect/parse registry interface + tests.
- [ ] S11.2 `TASK-chat-import-koboldlite-koboldcpp` - KoboldLite/KoboldCPP fixture normalizer.
- [ ] S11.3 `TASK-chat-import-jan-risuai` - Jan + RisuAI fixture normalizers.
- [ ] S11.4 `TASK-chat-import-characterai-chub-agnaistic` - Character.AI/Chub/Agnaistic/common JSONL fixture normalizers.

**Risks / security notes:** Export formats drift and are under-documented; fixture-first approach required. Character.AI/Chub exports may contain identifiers/links - treat as provenance, do not fetch. Keep disjoint from OpenWebUI S1/S2 to avoid detection regressions.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S0-S10 context)
- S1: `TASK-openwebui-import-s1-chat-json-normalizer` (disjoint; existing JSON normalizer path)
- `src/chat/import/normalizer.ts`
- `src/chat/import/types.ts`
- `src/routes/chats/import.ts`
