<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Wire scenario into model role autoroute

**Status:** Done
**Status Note:** Verified shipped on dev @ d43023a2 and closed in this worktree (line refs below are dev's). Production caller: `resolveGenerateTarget` (`src/generation/generate-route/resolve-options.ts:36-47`) resolves the `main` role with no client pin; `resolveModelRole` reads the admin-controlled `autoroute_scenario` (validated against `AUTOROUTE_SCENARIOS`) at `src/admin/model-roles.ts:152-168` and returns `source: "ranking"` via `scenarioDefault` (`:70-95,193-198`). Menu leg present: `packages/core/src/config/sections/menu-data.ts:12-17,28-33` and admin read `src/routes/admin/model-roles.ts:49,68`. Precedence DB > config > ranking > default at `src/admin/model-roles.ts:170-207`; ranking errors degrade to default at `:88-94`. Residual legs completed here: debug log of the chosen `source` in `resolveModelRole`, docs/changelog for ranking-row refresh. Tests: `src/admin/model-roles.test.ts:187-245`, `src/generation/generate-route/resolve-options.test.ts:173-202`, `src/routes/config-menu-editable-keys.test.ts:219-255`.
**Priority:** high
**Effort:** Medium
**Epic:** epic-model-rankings-history.md

**Summary:**

Close the Required 1.0.0 “use-case scenarios → optimal autoroute” clause. Scenario ranking exists and resolves a model, but no production caller supplies a scenario, so the shipped grading data never selects a chat model.

**Evidence (verified 2026-11-29, dev @ d43023a2 + this worktree; line refs are dev's):**

- `resolveModelRole(role, config, db, opts?)` and `scenarioDefault()` call `recommendScenarioModel` through the fixed scenario → metric map (`src/admin/model-roles.ts:70-95`, `src/models/scenario-ranking.ts:22-28,73-112`).
- Production caller: `resolveGenerateTarget` (`src/generation/generate-route/resolve-options.ts:36-47`), reached from `POST /api/generation/generate` (`src/generation/generate-route/handler.ts:112-116`); with no client-pinned provider/model the admin scenario chain runs.
- Admin input: `autoroute_scenario` is a flat editable key (`packages/core/src/config/sections/menu-data.ts:12-17`) mapped into the generation section (`:28-33`), validated against `AUTOROUTE_SCENARIOS` (`src/admin/model-roles.ts:161-164`; `packages/core/src/config/schema-class/validate.ts:77-85`) and read back by `GET /api/admin/model-roles` (`src/routes/admin/model-roles.ts:49`).
- Precedence DB override > config role > ranking > default (`src/admin/model-roles.ts:170-207`); ranking read failures degrade to default (`:88-94`).
- Tests: ranking + both override bypass tiers (`src/admin/model-roles.test.ts:187-245`), production chat-route wiring (`src/generation/generate-route/resolve-options.test.ts:173-202`), admin PATCH reachability (`src/routes/config-menu-editable-keys.test.ts:219-255`).

**Scope:**

- Choose one production call site (main chat role is the conservative default) and thread a scenario value into `resolveModelRole`. The value must come from explicit config or an admin-controlled per-chat/per-role setting, never from untrusted message text.
- Keep the existing precedence: DB override > config role assignment > scenario ranking > default.
- Expose the scenario choice in the existing admin model-roles surface or narrow the Required wording if the operator decides the API alone is enough.
- Add a test that proves a ranked model is selected when no override exists and that both override tiers still bypass ranking.

**Context:**

Resolved 2026-11-29: the caller and admin-menu legs landed on dev; this worktree closes the ticket after verifying them and completing the refresh-doc and source-log residuals.

**Caveats:** TOCTOU: rankings can change between resolution and generation; resolve per turn. Security: scenario is an internal selector, not user-controlled prompt text. Authorization: only admins may set the scenario/defaults. Parallelism: read-only ranking query; no shared write state. Lock/unlock lifecycle: n/a. Partial failure: ranking errors degrade to default (`src/admin/model-roles.ts:88-94`); kept. Rollback: config-driven opt-in, default unchanged. Stale state: ranking rows age; refresh documented in `docs/spec/integrations/llm-serving.md:216`. Data races: none added. Idempotency: same inputs → same model. Observability: chosen `source` logged at debug in `resolveModelRole` and reported by the admin model-roles response.

**Acceptance Criteria:**

- [x] At least one production model-role resolution passes a scenario and can return `source: "ranking"` — `src/generation/generate-route/resolve-options.ts:36-47`, `src/generation/generate-route/resolve-options.test.ts:176-202`.
- [x] DB and config overrides still bypass ranking, covered by tests — `src/admin/model-roles.ts:178-189`, `src/admin/model-roles.test.ts:207-244`.
- [x] The scenario input is admin-controlled and validated against the fixed scenario vocabulary — `packages/core/src/config/sections/menu-data.ts:12-17,28-33`, `src/admin/model-roles.ts:161-164`.
- [x] Docs/changelog state how autoroute is enabled and how ranking rows are refreshed — `docs/spec/integrations/llm-serving.md:214-216`, `CHANGELOG.md:52`.

