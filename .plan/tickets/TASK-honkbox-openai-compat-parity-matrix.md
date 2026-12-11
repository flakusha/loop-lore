<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox OpenAI-compat parity matrix

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-platform-integrations
**Tags:** honkbox, openai-compat
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Honkbox exposes OpenAI-shaped embeddings, rerank and audio routes, but the integration spec only documents llama-server / llama-swap surfaces. Add a config-level parity matrix so operators know which honkbox endpoints loop-lore can reach by configuration alone and which need adapter work. No live probing and no new provider family.

**Scope:**

- Add one "Honkbox OpenAI-compatible surfaces" subsection with a compact matrix to `docs/spec/integrations/llm-serving.md` (no new doc file).
- Rows: `POST /v1/chat/completions`, `POST /v1/embeddings`, `POST /v1/rerank`, `POST /v1/audio/transcriptions`, `POST /v1/audio/speech`, `GET /v1/audio/voices`, `POST /v1/images/generations`.
- Columns: endpoint, required request fields, auth header, response shape, loop-lore config path + file:line, status (`works by config` / `needs adapter` / `unknown`).
- Base each status on current dev source: `docs/spec/integrations/llm-serving.md:22-33` (chat/embedding endpoints), `:130-138` (`EMBEDDINGS_API=openai`, `EMBEDDINGS_BASE_URL`, `RERANK_MODEL`, `RERANK_BASE_URL`), and `src/integrations/honkbox/index.ts:1-155` (no embeddings/rerank/audio client export). Mark a row `unknown` when no loop-lore config path exists; do not infer one.

**Context:**

Filed from the 2026-12-05 honkbox integration gap handoff (`.tmp/research/honkbox-integration-actionable-gaps-2026-12-05.md` item 5). Research only; no docs in `docs/spec/integrations/` currently mention honkbox parity. The goal is a stable operator checklist, not an implementation commitment. No secret values, no live honkbox contact, no volatile metrics in the doc.

**Out of scope:** new honkbox audio/embedding provider module, audio implementation, honkbox-side changes, live-network tests.

**Acceptance Criteria:**

- [ ] Matrix subsection exists in `docs/spec/integrations/llm-serving.md` with all seven endpoint rows and the six named columns.
- [ ] Each row's status is backed by a source file:line; `works by config` rows name the existing config knobs, all other rows read `needs adapter` or `unknown`.
- [ ] No source file, schema, dependency or test touched; no test contacts a live honkbox.
- [ ] Markdown lint passes on the touched doc.
