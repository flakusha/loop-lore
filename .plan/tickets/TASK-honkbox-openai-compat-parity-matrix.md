<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox OpenAI-compat parity matrix

**Status:** In Progress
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

- [x] Matrix subsection exists in `docs/spec/integrations/llm-serving.md` with all seven endpoint rows and the six named columns.
- [x] Each row's status is backed by a source file:line; `works by config` rows name the existing config knobs, all other rows read `needs adapter` or `unknown`.
- [x] No source file, schema, dependency or test touched; no test contacts a live honkbox.
- [x] Markdown lint passes on the touched doc (`bunx markdownlint-cli2 docs/spec/integrations/llm-serving.md` → 0 issues).

Evidence (2026-12-17, worktree `tree/honkbox-conformance-1216` recreated
from dev 3d9ecc6b7): new `### Honkbox OpenAI-compatible surfaces`
subsection after the scoped-keys section in
`docs/spec/integrations/llm-serving.md`. Row verdicts audited against
current `src/`: chat completions works by config (dedicated setup:
`src/integrations/honkbox/provider.ts:212`, dispatch `:267-269`; config
entry `endpoint.ts:31-33`); embeddings works by config via the generic
OpenAI transport, no dedicated honkbox client
(`src/memory/embed-provider.ts:53-56`, `:112-118`, `:155-185`,
`:214-217`); rerank works by config unauthenticated only — Bearer is
resolved solely on the openrouter path (`src/memory/rerank.ts:146`,
`src/memory/background-transport.ts:49-50`), honkbox `score` shape
accepted (`rerank.ts:14-16`); audio transcriptions works via the
dedicated honkbox STT provider (`honkbox-stt.ts:206-218`, config +
`audio_cpp` gate `src/generation/audio/engine.ts:30-38`, `:65`); audio
speech works by config via the generic TTS provider base
(`openrouter-tts.ts:65`, `:81-97`) while the dedicated honkbox TTS uses
`/v1/synthesize` (`honkbox-tts.ts:5`); voices unknown — no `audio/voices`
reference anywhere in `src/`; images generations works by config
(`provider.ts:349-356`, `image-request.ts:174`,
`endpoint.ts:27-52`). Docs-only diff: only this ticket + the spec doc
changed; `docs/**` is dprint-excluded; markdownlint clean. Commit SHA
in the lane report (appended post-commit).

## 2026-12-18 honkbox gaps audit (M08)

- The matrix above is landed; its voices/rerank rows are now stale against
  M16 (voices discovery, `BUG-honkbox-tts-voice-engine-family.md`) and M18
  (rerank bearer + capability-gated swap,
  `TASK-rerank-via-honkbox-when-capability-enabled.md`).
- Scope: refresh those rows when M16/M18 land; add an env-gated live
  conformance script (assert depended-on paths exist in the server's
  `/v1/openapi.json` + live capabilities parse). One conformance script —
  no generated-types pipeline. The golden fixture version pin is fictional
  (X5) until a real version is captured under M07/H4.
- [ ] Voices and rerank rows match shipped behaviour after M16/M18.
- [ ] Field rename in a test honkbox build fails the conformance script by
      name.
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M08.
