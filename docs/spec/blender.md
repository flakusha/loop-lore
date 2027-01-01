<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Blender Index

Status: shipped index (2026-12-16), not aspirational design. Blender work crosses
two boundaries that must not be conflated: a local probe/validation bridge, and
remote submission through honkbox.

## What exists

| Surface | Entry point | Notes |
| --- | --- | --- |
| Local capability probe | `src/blender/bridge.ts:126` (`probeBlender`); pinned `REQUIRED_BLENDER_VERSION = "4.5.15"` (`:29`), stage vocabulary `BLENDER_STAGES` (`:30`) | Fail-soft: every failure is a value, never a throw (`:122-125`). The probe uses `dir()` membership because `hasattr(bpy.ops.object, x)` is always true (`:81-87`). |
| Local recipe runner (library only) | `src/blender/bridge.ts:181` (`runBlenderJob`); `scriptPath` is operator-provisioned and must never come from HTTP input (`:62`) | Per-instance FIFO serialization (`:178-180`). At index time the only callers are its tests (`src/blender/bridge.test.ts`); no production route calls it. |
| Cached discovery | `src/blender/discovery.ts:61` (`discoverBlender`), `:76` (`refreshBlenderDiscovery`), `:109` (`resetBlenderDiscovery`) | One cached snapshot, no TTL; a timed-out probe is a failure, not a stale-success signal (`src/blender/discovery.ts:5-7`). |
| Admin status route | `GET /api/admin/blender-status` in `src/routes/admin/blender-status.ts:56` | Admin-gated; never takes a binary path or flags from HTTP input (`src/routes/admin/blender-status.ts:5-8`). |
| Honkbox typed clients | `src/integrations/honkbox/blender.ts:181` (`submitHonkboxBlenderJob`, `POST /v1/jobs/blender` at `:23`), `:230` (`submitHonkboxMeshReroute`, `:24`) | No paths, raw scripts, or argv cross this boundary (`:180`). A missing honkbox boundary is a hard failure — never a fallback to the local bridge (`:30-31`). |
| Generation route (production path) | `POST /api/v1/generation/blender` in `src/generation/blender-gen-route.ts:47` (`handleBlenderGeneration`) | One synchronous honkbox run; on success the GLB lands as a model asset linked to the caller chat/message (`src/generation/blender-gen-route.ts:5-8`). Dispatch/persistence: `src/generation/honkbox-blender-dispatch.ts:219` (`dispatchHonkboxBlenderJob`), `src/generation/blender-glb-persistence.ts`. |

## Open / gaps

- Local submission is deliberately not wired: the bridge header records the
  operator decision that honkbox owns Blender render submissions and the local
  module is probe/validation only, with no duplicate route
  (`src/blender/bridge.ts:13-14`, TODO dated 2026-12-05). Do not read
  `runBlenderJob` as a shipped user-facing render path.
- With honkbox unconfigured, Blender generation fails closed by design
  (`src/generation/blender-gen-route.ts:7-8`); the local probe route above is
  the only local surface that still answers.

## Related docs

- [`docs/guide/honkbox-openscad.md`](../guide/honkbox-openscad.md) — sibling honkbox guide (OpenSCAD jobs/ingest; Blender submission is the typed client above)
- [`docs/spec/integrations-architecture.md`](integrations-architecture.md) — honkbox is one provider behind the integrations boundary
