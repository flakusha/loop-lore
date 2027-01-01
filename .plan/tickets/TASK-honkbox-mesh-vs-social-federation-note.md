<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox mesh vs social federation note

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-platform-integrations
**Tags:** honkbox, federation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

"Federation" has two unrelated meanings in this project: social/instance federation (`docs/spec/federation-*.md`) and honkbox's model-serving mesh reroute (`src/integrations/honkbox/blender.ts:24,237-286`). Record the boundary in the integration spec so future tickets do not invent a shared auth, identity or routing contract between them.

**Scope:**

- Add a short "Terminology boundary" paragraph to an integration doc under `docs/spec/integrations/` (prefer `llm-serving.md`).
- State explicitly: social federation is actor/instance-level sharing; honkbox `/v1/mesh/reroute` is a hop-local model-serving remote-execution path using `x-mesh-*` hints, with no credentials forwarded.
- State: the two axes share no auth, peer identity or routing contract; social federation behavior and honkbox mesh behavior stay independent.
- Cross-link `docs/spec/federation-*.md` and `src/integrations/honkbox/blender.ts` by path. No code, route, schema or API rename.

**Context:**

Filed from the 2026-12-05 honkbox integration gap handoff (`.tmp/research/honkbox-integration-actionable-gaps-2026-12-05.md` item 6). `.tmp/research/00-federation-review-index.md` parks the honkbox adoption decision; the honkbox mesh client is already in dev source. No committed spec currently names the boundary (`docs/spec/integrations/` has no honkbox mention except an unrelated line in `video-generation.md`). Documentation-only, no operator decision required.

**Out of scope:** unified federation protocol, peer identity/trust work, cross-domain routing, mesh execution changes.

**Acceptance Criteria:**

- [ ] A boundary paragraph exists under `docs/spec/integrations/` with both definitions and the explicit "no shared auth/routing contract" statement.
- [ ] The paragraph links the social-federation specs and the honkbox mesh reroute source by path.
- [ ] No source, route, schema or config file changed; markdown lint passes on the touched doc.
