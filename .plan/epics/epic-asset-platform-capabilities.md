<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Asset Platform Capabilities (Messenger/Social Patterns)

**Overview:** (see sections below)


**Status:** In Progress
**Status Note:** B1 dedup defect wave fixed; alt_text + VLM captioning + tag propositions shipped; shared generated-image asset registration helper landed `873a94ffd` + `0a40f51e4` (`registerGeneratedImageAsset` shared by ComfyUI/Honkbox/sd-server image-edit providers); content-addressed store, renditions, GC, ops language still open
**Priority:** Medium
**Effort:** Large (batch-decomposable; each batch ships standalone value)
**Type:** Feature Epic
**Tags:** assets, messages, uploads, renditions, dedup, rag, assistant

## Summary

Generic social-network / messenger / chat asset patterns, adapted to loop-lore
as **platform substrate** under the avatar/VN/generation features: content
addressing, renditions, upload UX, in-chat asset semantics, lifecycle/GC,
sharing hardening, and a machine-readable asset surface that later feeds RAG,
assistant deterministic-edit workflows, and communication features.

Positioning: the four avatar epics (regen / transforms / alpha / wardrobe) are
*consumers*; this epic is the *infrastructure* they keep reaching for (a
renditions row for baked crops, a pHash for sprite dedup, a backlink query for
"where is this avatar used"). Build it once here, feed every feature batch.

## Current State (verified 2026-10-09)

- `src/assets/`: service (create/read/delete/links/detect/validate/store-file/
  upload-encryption), `metadata.ts` = **upload-time extract** (dimensions,
  type, header-level alpha — cf. `BUG-asset-webp-vp8x-dimension-truncation`),
  `shares.ts` = visibility + per-user share records. `assets` + `asset_links`
  polymorphic linking (`002_assets.ts`). Upload accepts `alt_text`
  (sanitized); asset tags + tag propositions (`tag-propositions.ts`) are live.
- Gallery (`epic-frontend-gallery.md`) still renders full-size blobs at 4:3
  cards — **no server-side rendition ladder** (thumbs are per-file
  best-effort, not a rendition table).
- `ModelRole.Captioning` is **wired**: `resolveModelRole` resolves it;
  `src/generation/caption-route.ts` + the assistant `/caption` command persist
  VLM captions into `assets.alt_text`.
- `content_hash` (SHA-256) dedup is correct as of the defect wave below: the
  key covers owner + hash + encryption tier (+ key id when encrypted) under
  partial unique indexes with a conflict-skip insert, and `dedupe: false`
  persists a NULL hash. Still per-owner (no cross-user dedup) and no
  blob/refcount layer — the B1 content-addressed store is unbuilt. No orphan
  GC, no albums, no sticker concept, no storage budget, no "recent assets"
  picker.

## Batches (each independently shippable)

### B1 — Content foundation: dedup, renditions, privacy strip

- **Content-addressed store:** BLAKE3 hash at upload; `assets.blake3` +
  unique-ish lookup — identical bytes stored once, linked many times. Big win
  here (larger than in stock messengers) because generation loops re-produce
  near-identical sets; pairs with edit-model img2img variants.
- **Renditions table:** `asset_renditions(asset_id, kind, path, width, height,
  bytes)` — `thumb_s | thumb_l | lqip (blurred placeholder) | poster (video
  frame) | baked` (the `derive` bake output of
  `epic-asset-transform-metadata.md` = a rendition, not a new root asset).
  Gallery + chat image bubbles switch to thumbs with LQIP progressive swap.
- **EXIF/GPS strip on share/attachment boundary** (privacy default like
  WhatsApp/Signal): keep original bytes for own gallery metadata view; serve
  stripped derivative to other users. `has_location` flag from `metadata.ts`
  extraction decides when the strip path fires.

#### B1 Defect tickets (filed 2026-10-01, gallery/dedup review — all fixed)

Blocking defects in the *then-current* per-owner `content_hash` dedup. All six
are fixed; the dedup key now covers owner + hash + encryption tier (+ key id
when encrypted) under partial unique indexes with a conflict-skip insert, and
derivative links carry proper asset→asset provenance. Kept as the design
record the B1 content-addressed store builds on.

- [`BUG-comfyui-edit-provider-persists-nothing-ownerid-system-violat.md`](../tickets/BUG-comfyui-edit-provider-persists-nothing-ownerid-system-violat.md)
  — ComfyUI image-edit passes `ownerId: "system"`, violating the
  `assets.owner_id` FK. The provider cannot persist a result at all. Fix first;
  it is one line and unblocks the provider.
- [`BUG-asset-dedup-collapses-all-users-edits-onto-one-system-owned-.md`](../tickets/BUG-asset-dedup-collapses-all-users-edits-onto-one-system-owned-.md)
  — with ownership fixed, a shared system owner makes every user's
  byte-identical output resolve to one row carrying the first user's chat
  links. Cross-tenant content mixup. Requires real per-user ownership on the
  write path, which is also what B1's blob layer needs.
- [`BUG-new-edit-iterations-collapse-onto-an-existing-asset-row-inst.md`](../tickets/BUG-new-edit-iterations-collapse-onto-an-existing-asset-row-inst.md)
  — an edit whose bytes match an existing asset collapses onto that row,
  inheriting its visibility and shares. This is the copy-on-write contract the
  gallery needs; the dedup must not run on derivative-creating paths.
- [`BUG-asset-dedup-ignores-requested-encryption-tier-and-key-return.md`](../tickets/BUG-asset-dedup-ignores-requested-encryption-tier-and-key-return.md)
  — dedup keys on hash + owner only, so an encrypted-chat upload receives the
  existing unencrypted row. Determines the final dedup key columns.
- [`BUG-createasset-content-hash-dedup-is-a-check-then-act-race-with.md`](../tickets/BUG-createasset-content-hash-dedup-is-a-check-then-act-race-with.md)
  — 8 concurrent identical uploads produced 8 rows. Needs a partial unique
  index (new forward migration) + upsert. Sequence after the dedup key is
  settled, since the index must cover the final columns.
- [`BUG-image-edit-derivative-link-files-an-asset-id-under-entity-ty.md`](../tickets/BUG-image-edit-derivative-link-files-an-asset-id-under-entity-ty.md)
  — derivative link uses `entity_type=actor` with an asset id, so
  `deleteAsset`'s derivative GC never collects it. Latent: the module has no
  external importer today.

### B2 — Chat/upload UX patterns

- **Optimistic upload**: local blob renders in composer/message instantly,
  server id backfills; failed sends queue with retry (messenger-standard;
  current flow blocks on upload).
- **Client-side downscale + paste/drag-drop multi-file** in composer.
- **Albums/carousels**: group N assets into one message unit (grid bubble,
  click-to-swipe) — generation batches ("send me 4 variants") map naturally.
- **Recent-assets picker** (recently-used tray in composer) — reuse of
  uploaded/generated assets instead of re-generating.
- **Shared-media tab per chat** (Telegram/WhatsApp group-info): assets linked
  to a chat, grouped by type/date — query over `asset_links`, no new storage.

### B3 — Lifecycle & governance

- **Orphan GC**: reference count over `asset_links` (+ renditions inherit);
  sweep job for zero-ref rows after retention window. Safety net under every
  regen/edit feature (epic-avatar-regeneration-control deletes-and-replaces
  constantly — GC makes that cheap and undoable).
- **Soft-delete + trash window** for assets (restore before GC finalizes).
- **Storage budget per user/world** + usage report + bulk cleanup tool
  (mirrors the `src/memory/` budget pattern, on-disk variant).
- **Share-link hardening**: expiry, max-views, single-use tokens on top of
  existing `shareAsset`; view/download separation.

### B4 — Machine-readable surface (RAG + assistant feeds)

- **Alt text / caption fields** on assets: user-set alt (a11y — complements
  `epic-accessibility-input.md`) + **VLM auto-description** — finally wire the
  dead `ModelRole.Captioning` into `caption-route.ts` per
  `epic-aux-enrichment-pipeline.md` batch 1.
- **Asset → RAG index**: descriptions, captions, OCR text (docs/images), tags
  become retrievable context (`epic-rag-*` family); chat images stop being
  black boxes to recall/summarization.
- **Perceptual hash** (`pHash/dHash` on store): find-similar, duplicate
  generation detection, "same avatar under different crop".
- **Backlinks API**: `GET /assets/:id/usage` — where is this asset referenced
  (messages, characters, worlds, cards) — debugging + safe-delete + GC input.

### B5 — Deterministic asset ops (assistant workflow substrate)

- **Ops language**: JSON transform program per asset —
  `{ op: "crop|rotate|flip|resize|annotate|stack|filter", params: ... }[]` —
  stored as metadata, applied **server-side deterministically** to produce a
  rendition. `asset_transforms` (context framing epic) becomes the single-op
  special case of this list.
- Assistant/GM can emit ops (deterministic, auditable, replayable) where today
  it can only re-roll a whole generation; re-running an ops list on a new
  generation = the "inherit previous crop" rule in
  `epic-avatar-regeneration-control.md` generalized.
- **Sticker packs**: pre-cut transparent assets + recently-stuck history —
  composition of B1 renditions + `epic-avatar-alpha-vn-layering.md` alpha +
  ops language (auto-cutout = a stored op).

### B6 — Asset RAG operations: freshness, privacy, budget, preview, tagging

- **Caption/OCR freshness**: VLM caption + OCR text versioned per asset
  (`caption_version` pinned to source rendition hash); transform/derive/regen
  bumps the version and marks the index row stale until re-caption; stale
  descriptions surface with a `caption_stale` flag in preview, never as fact.
- **Strip-before-index privacy**: EXIF/GPS + PNG text chunks stripped before
  RAG text (B1 strip path reused); `has_location` assets index caption only,
  never raw metadata. Ingest originals, never thumbs/LQIP renditions.
- **Processing lifecycle**: ingestion states `pending/processing/indexed/failed`
  with retry + admin visibility; video keyframe + audio diarization cost-capped
  per asset (ties B3 storage budget).
- **Context-inclusion budget**: asset text (caption, OCR, tags) enters the prompt
  via `src/assistant/prompt-budget.ts` with explicit precedence
  (lore, memory, then asset) + per-chat toggle; asset tokens counted.
- **Unified preview contract**: gallery + chat + assistant `/asset-preview` share
  one shape — original ref, decomposed/human repr (unified epic), backlinks,
  caption + staleness flag, tags + pending propositions.
- **Tag governance**: `proposeTags`/`dismissProposition` exist
  (`src/assets/service/tag-propositions.ts`); missing: human review queue,
  vocab merge/rename admin UX (`renameAssetTag` exists, needs surface),
  tag-to-RAG weight, facet search UI. pHash similarity stays separate from
  semantic tags — different signals, never conflated.

## Work Items

- [ ] B1: `assets.blake3` + dedup-on-store; `asset_renditions` table + thumb/LQIP
      pipeline (Bun.image) + gallery/bubble switch; EXIF strip path on
      external serve

- [x] B1 defects (see B1 Defect tickets): ComfyUI ownerId FK, cross-user dedup
      collapse, edit-iteration collapse, encryption-tier blindness, TOCTOU race,
      derivative-link entity_type — all fixed; B1 store design proceeds on top
- [ ] B2: optimistic upload state machine + retry queue; client downscale;
      album message kind; recent-picker; shared-media tab
- [ ] B3: ref-count view + GC sweep job; soft-delete column + restore; budget
      checker (structured-logging + admin report); share token expiry/views
- [ ] B4: pHash on store; usage/backlinks query + endpoint; RAG ingestion
      adapter (alt_text columns + Captioning-role captioning into alt_text are
      done — see Current State)
- [ ] B5: ops-list storage + deterministic executor (sandboxed sharp-class ops
      only); assistant tool emitting ops; sticker kind atop alpha + recents
- [ ] B6: `caption_version` + stale flag; strip-before-index rule; ingestion
      states + retry; prompt-budget asset policy; unified preview shape;
      proposition review queue + tag-to-RAG weight
- [ ] Tests per batch: dedup identity + ref-count math, GC never touches
      referenced rows, strip-on-serve keeps own copy intact, ops executor
      determinism (same input+program → same bytes), backlinks completeness
      fixture

## Non-Goals

- CDN/edge infrastructure (single-node Bun serving stays; renditions prepare
  for it).
- Full media editing suite (ops language is deterministic primitives, not a
  canvas).
- E2E encrypted media relay semantics (crypto epic owns transport).

## Acceptance Criteria

- Each batch ships behind its own gate with green `bun run check`
- Re-generated avatar sets consume zero extra bytes for identical outputs
  (dedup proof)
- Chat image bubbles never load original bytes (renditions proof)
- A generated image is searchable by description in RAG recall (B4 proof)
- Assistant can produce a correct avatar crop **without** any image-model call
  (B5 proof: ops list → rendition)
- Edited/derived asset never shows a stale caption (freshness proof)
- EXIF/GPS text absent from the RAG index fixture (privacy proof)
- Asset tokens counted inside the prompt budget with precedence respected (budget proof)

## Related

- `epic-asset-transform-metadata.md` — single-context crop rows ⊂ B5 ops lists;
  bake/derive → B1 rendition
- `epic-avatar-regeneration-control.md` — replace/delete churn → B3 GC
- `epic-avatar-alpha-vn-layering.md` — matting = stored op; stickers reuse alpha
- `epic-wardrobe-avatar-variants.md` — variant grids render via B1 thumbs
- `epic-aux-enrichment-pipeline.md` — B4 wires its dead Captioning role
- `epic-frontend-gallery.md` — first consumer of renditions + shared-media
- `epic-rag-ingestion.md` / `epic-rag-context-sources.md` — B4 adapter target
- `epic-messages.md` — album kind + optimistic send surface
- `epic-rag-assets-unified-storage-and-assistant-flows.md` — decomposition + gallery preview view consume B4/B6 surface
- `src/assistant/prompt-budget.ts` — host for the B6 asset-inclusion policy
- Platform-research candidate 16 (in-chat edit) — B5 ops + `src/image-edit/` follow-up

## Docs-Gap Audit Remainders (2026-09-19)

- [ ] [gap-audit E22] Visual NSFW/PII upload-analysis hook at attachment ingest

## Research addendum (2026-11-25)

- DCC library research (`.tmp/research/dcc-libraries/README.md`) maps the missing gallery seams to existing code: `GalleryAssetItem` is the shared view-model across htmx, JSON consumers and egui; `/thumb` → `eguiThumbReady` → `egui::TextureHandle` is the existing decode sink; signed `/raw` and the preview modal shell are reusable. No new storage primitive is needed for still-image variants.
- Bundle DTO and a shared filter evaluator are candidate additions to B4/B6, gated on a named consumer: export/gallery must consume `BundleManifestEntry.provenance` and one evaluator must serve both web and egui filters before either is filed as a ticket.
- Unified preview contract should be expressed as typed `PreviewDescriptor`/`PreviewVariant` values in the shared view-model; web and egui render the same variant tags. Keep `key`, `asset_id`, `sha256` and `size_bytes` as the dedup/evidence spine; `media_kind`, `variant_kind`, `source_asset_id` are additive fields.
- Album ordered selection stays deferred until a named consumer requires it; the research explicitly rejects speculative gallery wiring for album manifest order.
- Verified gaps to preserve in acceptance criteria: `AssetType.Model` and GLB MIME exist but `detectAssetType` returns `Other` and `MIME_MAP` lacks `glb`/`gltf`; no GLB poster rendition; both preview modals lack a `model` branch.
