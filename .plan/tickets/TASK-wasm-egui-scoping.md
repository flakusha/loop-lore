<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: WASM egui frontend — 1.0.0 scoping

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Type:** Task
**Tags:** egui, wasm, frontend, 1-0-0, scoping
**Epic:** epic-experimental-egui-frontend.md
**Caveats:** Security: an out-of-origin egui client needs CORS (`TASK-cors-middleware`, Not Started) — the 1.0.0 slice keeps the egui client same-origin. Authorization: every surface the egui client renders must go through the same permission-scoped API as htmx; the client layer adds no authorization of its own. Bundle budget: the wasm artifact is size-gated (see `docs/meta/research/egui-frontend-adoption.md`); a regression past the recorded budget fails the slice. Partial failure: the egui client is a progressive enhancement — a wasm load failure must leave the htmx/Alpine client fully functional. Rollback: the client is served from one route (`src/routes/views/egui.ts`) and one bridge module, so it can be disabled without touching htmx. Stale state: the bridge's browser-side context is versioned (`EGUI_CONTEXT_KEY`) — a version mismatch must reset, not merge. Observability: no new telemetry; the existing request log covers the calls.

**Summary:**

Scoping ticket for the "working wasm egui frontend implementation" desirable item, now folded into the 1.0.0 release scope. The Rust/WASM egui client already ships to dev; what remains for 1.0.0 is a bounded, verifiable surface set plus the client-agnostic view-model layer it depends on. This ticket states the 1.0.0 boundary and the acceptance criteria — it does not itself implement the client.

**Context:**

Current state on dev (verified read-only at the worktree base):

- The wasm client exists and is served: `src/routes/views/egui.ts:41` (`serveEguiFrontendPage`) and the module import at `src/routes/views/egui.ts:96` (`import("/egui/app.js")`).
- The Rust crate is real and versioned: `native/loop-lore-egui/Cargo.toml:2-3` (`loop-lore-egui`, `0.1.0`), `:13` (`crate-type = ["cdylib", "rlib"]`), `:25-26` (`egui`/`eframe` `0.36`, `glow` renderer).
- The wasm artifact is a build product: `src/build/egui-artifact.ts:33` (`EGUI_WASM_FILE = "app_bg.wasm"`), built by `package.json:26` (`build:egui`).
- The browser-side bridge and the htmx → egui → htmx handoff exist: `src/frontend/egui-bridge.ts:25` (`EGUI_CONTEXT_KEY`), `:83` (`handoffToEgui`), `:95` (`returnToHtmx`).
- The epic records that parity roadmap rows 1–6 (JSON view-models, SSE streaming, emoji shortcodes, command surface, gallery surface, handoff) are shipped, and that only the base client-agnostic view-model layer is still open: `.plan/epics/epic-experimental-egui-frontend.md:11`.

"Done" for 1.0.0 means:

1. The egui wasm client is a supported client for the same surface set as htmx — chat, gallery, command surface, streaming — with no egui-only feature that htmx lacks.

2. The client-agnostic view-model layer is closed: `TASK-frontend-view-model-extraction` and `TASK-frontend-view-model-json-negotiation` (both In Progress) land, so both clients render one JSON view-model.
3. The egui client stays a progressive enhancement: the wasm artifact builds reproducibly via the pinned toolchain (`package.json:26`), stays inside the recorded bundle budget, and a failed wasm load leaves the htmx client untouched.
4. The client is documented as experimental-but-supported in the 1.0.0 release notes, with the CORS limitation stated (out-of-origin use is not in scope).

git issue: 4697fa5

Explicit non-goals:

- Out-of-origin / cross-site egui deployment (`TASK-cors-middleware` stays Not Started).
- A wgpu or WebGPU renderer, native (non-wasm) egui, or a canvas island embedded in htmx pages — all rejected in `docs/meta/research/egui-frontend-adoption.md`.
- Any new egui-only parity work beyond the shipped roadmap rows 1–6 and the view-model layer.
- A second Rust copy of shared registries (emoji, command palette) — the server stays the single source.

Non-duplication rationale — existing tickets checked and why they do not cover this:

- `TASK-egui-wasm-embed-spike.md` (Done): a measurement spike (build time, bundle bytes, glow vs wgpu). It is evidence, not a scope; it states no 1.0.0 surface set.
- `TASK-egui-to-wasm-experimental-frontend-crate-json-client.md` (Done): created the crate/client that ships. Done — nothing left to scope.
- `TASK-frontend-view-model-extraction.md` (In Progress) and `TASK-frontend-view-model-json-negotiation.md` (In Progress): the implementation legs of the still-open base layer. They are build tickets for one layer; neither states which surfaces the egui client must serve for 1.0.0.
- `TASK-egui-gallery-surface-grid-filters-thumbnails-upload.md`, `TASK-egui-command-surface-parity-palette-role-gated-commands-slas.md`, `TASK-egui-sse-response-streaming-through-the-browser-bridge.md`, `TASK-egui-emoji-shortcode-support-registry-parity-autocomplete-bu.md`, `TASK-json-view-models-for-gallery-and-chat-list-endpoints-egui-cl.md`: shipped parity rows (see `epic-experimental-egui-frontend.md:211-215`).
- `epic-experimental-egui-frontend.md` (In Progress): the epic is the roadmap, not the 1.0.0 release boundary; it is linked here as the owning epic.

**Acceptance Criteria:**

- [ ] The 1.0.0 egui surface set is written down as the four surfaces above and matches what `src/routes/views/egui.ts` + `src/frontend/egui-bridge.ts` serve on dev; any gap is either fixed or explicitly dropped from the set.
- [ ] `TASK-frontend-view-model-extraction` and `TASK-frontend-view-model-json-negotiation` are Done, and one JSON view-model serves both clients.
- [ ] `bun run build:egui` produces `app_bg.wasm` from a clean checkout, and the artifact size is recorded against the budget in `docs/meta/research/egui-frontend-adoption.md`.
- [ ] A wasm load failure leaves the htmx/Alpine chat usable (verified by the existing `src/routes/views/egui.test.ts` surface plus one failure-path case).
- [ ] The 1.0.0 release notes state that the egui wasm client is experimental-but-supported, same-origin only, and which surfaces it covers.