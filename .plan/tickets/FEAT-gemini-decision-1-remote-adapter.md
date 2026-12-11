<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# FEAT: Gemini Decision 1 remote adapter

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-classifier-template-packs.md
**Caveats:** security, credentials, wire-format drift, partial failure, stale state, observability, parallelism, rollback — each detailed below.

**Summary:** Add a remote Gemini adapter for the aux-pipeline decision transport so a decision-model classification can be answered by Google's Decisions API (`POST https://generativelanguage.googleapis.com/v1beta/decisions`, auth `x-goog-api-key`) instead of the local llama.cpp `/v1/systemone` oracle — with the loopback oracle kept as the default and the fallback.

**Context:**

Verified on dev (read-only `git grep`/`git show` against `dev`):

- There is **no** Gemini/`generativelanguage` client anywhere in `src/` or `packages/`: `git grep -ril generativelanguage dev -- src packages` and `git grep -ril x-goog-api-key dev -- src packages` both return nothing. The only `gemini` hits in `src/` are the **gemini-cli ACP harness flavor** (`src/integrations/harness/gemini-cli.ts`, `flavor-factories.ts:42`) and locale strings — a different surface, not reusable here.
- The current decision transport is **loopback-only and unauthenticated**: `src/aux-pipeline/decision-client.ts:81` (`isLoopback`) and the guard at `:178` reject any non-loopback base URL; the client posts to `${baseUrl}/systemone` (`:183`) and expects the llama.cpp decision-model envelope (`model` + `answers` + `usage.prompt_tokens`/`completion_tokens`, `:55-61`, validator `:103`).
- The decision path resolves its endpoint from the **existing** provider-instance config: `src/aux-pipeline/decision-registry.ts:78-84` (`findDecisionBaseUrl`) looks the provider name up in `config.generation.providers.openaiCompatible` (`packages/core/src/config/schema/providers.ts:200`, `ProviderInstanceConfig` `:19` with `apiKey` `:27` and `allowedHosts` `:46`).
- The provider registry (`src/generation/providers/registry.ts:37` `registerProvider`, `:309-358` `initializeProviders`) registers **chat** providers with `complete`/`stream` dispatchers; remote-HTTP precedents for credentialed calls are `src/generation/providers/anthropic/http.ts` (per-request `x-api-key` header) and `src/generation/providers/google-translate/` (the smallest remote-HTTP provider module).
- Gemini's Decisions API is a **different wire format** from the llama.cpp decision envelope: the request body uses `input` (not `state`) and a `questions` map; the response carries `answers` keyed by question id with `type`/`choice`/`probabilities`/`confidence`/`score`/`noul`, usage under `total_input_tokens`/`total_output_tokens`, and **no `model` field**. The existing `validateDecisionResponse` returns `null` for such a body, so a Gemini answer set needs its own request/response mapping rather than a URL swap.
- The tracker decision (`TASK-epic-release-1-0-0.md:47`) recorded this item as a remote API that is "not a local model and not a config-only change — the current decision client is loopback-only and unauthenticated", and required a FEAT to be filed **before** building a Gemini adapter. The operator directive of 2026-12-11 folds the item into the 1.0.0 release scope; the build lane therefore has to land the credential + host-approval plumbing described below, not just a URL.

Size: XS filing / M build (per the tier234 premise recheck).

**Acceptance Criteria:**

- [ ] A Gemini decision transport posts to the Gemini Decisions API with an `x-goog-api-key` header and no `Authorization` header; request and response bodies are mapped to/from the existing `DecisionQuestion` / `DecisionAnswers` shapes, including `choice`/`probabilities`/`confidence`, `score`, and `noul` answers, and Gemini's `total_input_tokens`/`total_output_tokens` usage.
- [ ] A Gemini answer set that fails validation (missing `answers`, wrong answer `type` for a question, `choice` outside the offered criteria, non-finite probability) resolves `null` and never throws — the same graceful contract `callAux` has today.

git issue: d6a9162

- [ ] The transport is selected through existing config only: the decision provider instance's `baseUrl`/`apiKey`/`allowedHosts` are reused; **no** new config schema section, env var, or provider kind is introduced.
- [ ] A remote Gemini endpoint whose host is not in the instance's `allowedHosts` is refused before any outbound request is made (the existing SSRF/host-approval validator path is used, not a bespoke check).
- [ ] The loopback-only llama.cpp decision path is unchanged: `src/aux-pipeline/decision-client.ts` still refuses a non-loopback base URL for the local oracle, and the local oracle remains the default.
- [ ] When the Gemini decision transport fails (network, timeout, non-2xx, unparseable body), the aux pipeline falls back to the generative auxiliary path — the outcome is indistinguishable from today's local-oracle failure.
- [ ] Hermetic colocated tests cover: successful choice/score/noul mapping, invalid answer set → `null`, non-2xx → `null`, missing API key → `null`, and a non-approved remote host → refused without a fetch call.
- [ ] No new runtime dependency is added.
- [ ] `bunx tsgo --noEmit --project tsconfig.backend.json`, `bunx dprint check` on the touched files, and eslint on the touched files pass.

## Scope

- A Gemini decision transport module that maps the aux decision request onto the Gemini Decisions API and the Gemini answer set back onto `DecisionAnswers`/`DecisionResponse` (`src/aux-pipeline/decision-client.ts:20-61`).
- Endpoint + credential resolution for that transport, reusing the existing provider-instance config (`baseUrl`, `apiKey`, `allowedHosts`) — no new config schema section.
- Auth via the `x-goog-api-key` header (precedent: `src/generation/providers/anthropic/http.ts`).
- Remote-host approval through the existing `allowedHosts` / SSRF validator path (`packages/core/src/config/schema/providers.ts:46`; `src/utils/validation.ts` provider-URL validation) so a remote decision endpoint cannot be reached without an approved host.
- Selectability beside the local oracle: the Gemini decision endpoint is usable as a decision provider while `llama-swap`/`d3-2b` stays the default oracle, and any Gemini failure falls back to the generative auxiliary path exactly as `callAux` does today.
- Colocated tests mirroring `src/aux-pipeline/decision-client.test.ts` (hermetic, injected `fetchImpl`).

## Non-goals

- The **gemini-cli ACP harness flavor** (`src/integrations/harness/gemini-cli.ts`) — a separate CLI-harness surface; none of its code or tickets are reused.
- `TASK-gemini-provider.md` (`epic-platform-integrations`) — the generic "Gemini Provider" placeholder stub; this ticket is the decision-1 transport and does not replace it.
- Gemini **chat** generation via the OpenAI-compatible `/v1beta/openai/chat/completions` surface — not the decision-1 surface.
- Replacing `llama-swap`/`d3-2b` as the 1.0.0 decision oracle, or changing the generative fallback order.
- New dependencies, a new config schema section, or a new transport stack beyond one HTTP client reusing the existing safe-fetch/JSON plumbing.

## Caveat detail

- Security: the loopback-only guard in `src/aux-pipeline/decision-client.ts:81`/`:178` is a deliberate boundary for the local oracle. Relaxing it for a remote, credentialed endpoint must not become a blanket "any host is allowed" — the remote host has to pass the existing `allowedHosts` approval path, and the API key must never be logged or echoed in errors.
- Credentials: `x-goog-api-key` is a bearer-equivalent secret. It must come from the existing provider-instance credential surface (server key / BYOK), never from a URL query string, and must not be persisted in the ticket, logs, or the routing-decision records.
- Wire-format drift: the Gemini Decisions API is a beta remote API whose request/response fields may change independently of this repo. The mapping must fail closed (`null`), and the adapter must be pinned to a documented endpoint/model rather than chasing "latest" behaviour.
- Partial failure: the Gemini transport, the local oracle, and the generative fallback are three layers; a Gemini failure must degrade to the local oracle (or generative path), never abort the request.
- Stale state: the decision path resolves its endpoint from `config.generation.providers.openaiCompatible` at call time (`decision-registry.ts:78`); a provider rename or removal must not leave a cached Gemini endpoint behind.
- Observability: failures must name the endpoint and the failure class (auth, host-not-approved, timeout, invalid body) so an operator can tell a bad key from a blocked host.
- Parallelism: the aux pipeline calls the decision transport concurrently for classifier stages; the adapter must not introduce shared mutable state between concurrent decision calls.
- Rollback: the local llama.cpp oracle must remain selectable and the default, so a Gemini-side outage rolls back by configuration alone.

**Related:** `TASK-epic-release-1-0-0.md` (tracker decision log), `TASK-llama-cpp-decision-model-client-for-aux-classification.md` (the local oracle this adapts beside), `TASK-gemini-provider.md` (generic Gemini provider placeholder — distinct scope).
