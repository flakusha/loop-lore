# Dedup next candidates (ranked)

Smallest/safest first (by clone size and coupling):

1. JSON-object slice extraction in `parseAnalysis` / `parseInjectionVerdict` — DONE this slice (extracted `extractJsonObject` into core safe-json).
2. `src/chat/invites/redeem.ts` vs `src/chat/world-invites/redeem.ts` (20 lines) — identical redeem tail; candidate for shared helper.
3. `src/generation/tools/give-item.ts` vs `place-item.ts` (22 lines) — shared item-resolution tail; partially shared via placement-shared. DONE (shared resolveApprovedPlacementTarget).
4. `src/generation/routing/generation-history.ts` vs `media-history.ts` (23+26 lines) — generic performed-history class extraction.
5. `src/story/items/actor-inventory.ts` vs `npc-inventory.ts` (21+17 lines) — shared inventory helpers. DONE (shared select + row mapper).
6. Provider http.ts clones (anthropic/deepl/libretranslate/google/ollama/openai) — large; defer.
7. Route boilerplate clones (agency, nsfw, story-items, etc.) — many; defer to route helper refactor.
8. Job-store prune logic (emotion-avatar/matting/export-sse) — generic store; defer.

Applied this slice: only #1.
Applied this slice: candidate #1 (extractJsonObject into core safe-json; used by parseAnalysis + parseInjectionVerdict). Targeted tests: 30 pass.
Applied this slice: #5 partial (shared toItemInstance row mapper in actor-inventory). Targeted tests: not run.
Applied this slice: #2 partial (extracted inactiveInviteError helper shared by chat/world redeem portals). Targeted tests: 56 pass, typecheck clean. Commit 6ba1eaa1c.
Applied this slice: #5 (extracted shared `WORLD_ITEM_INSTANCE_SELECT` + `toItemInstance` into `inventory-shared.ts`; used by actor-inventory and npc-inventory incl. batch). Targeted tests: 40 pass (actor-inventory + instances). typecheck:backend PASS. dprint fmt clean.
Applied this slice: #3 (extracted `resolveApprovedPlacementTarget` into placement-shared; give-item/place-item now share world+definition+approved-check tail). Targeted tests: 14 pass (give-item + place-item). typecheck:backend PASS. dprint fmt clean.
Applied this slice: #4 (extracted shared `StringKeyedPerformedHistory` into `performed-history.ts`; generation-history and media-history now thin wrappers over shared rolling-window core). Targeted tests: 52 pass (generation-history, media-history, failover-key-scope, image-engine index, video-engine). typecheck:backend PASS. dprint fmt clean.
Applied this slice: #2 (extracted shared `assertInviteConsumed` post-consume guard into `redeem-core.ts`; chat/world redeem portals now share missed-consume + post-consume-expiry logic). Targeted tests: 26 pass (6 invite test files). typecheck:backend PASS. dprint fmt clean.
Applied this slice: #2 follow-up (extracted shared `listInviteRows` into `invites/list-core.ts`; chat/world list wrappers now share scope-table list query). Targeted tests: 10 pass (`tests/e2e/flows/invite-join.test.ts`). typecheck:backend PASS. dprint fmt clean.
Applied this slice: #2 follow-up (extracted shared `toInviteBaseRow` + `InviteDbRowBase` into `invites/to-row-core.ts`; chat/world `toRow` now thin scope wrappers). Targeted tests: 14 pass (2 to-row + invite-join). typecheck:backend PASS. dprint fmt clean.
Applied this slice: candidate #1 (dedup game-canvas a11y clamp; draw.ts + click.ts now use shared clampCell from a11y.ts). Targeted tests: 12 pass, 23 skip (4 game-canvas suites). typecheck:backend PASS. dprint fmt clean.
Applied this slice: honkbox dedup (replaced exact local `asRecord`/`asString` duplicates with imports from `src/utils.ts` in catalog-search.ts, downloads.ts, video.ts, routes/admin/honkbox-status-live.ts; kept catalog-search `asNumber` local). Targeted tests: 33 pass (3 honkbox suites). typecheck:backend PASS. dprint fmt clean.
Applied this slice: candidate 3 (dedup cli/harness-format.ts local isRecord — exact semantic match; replaced with import from ../utils.ts, kept Row alias). Targeted tests: 6 pass (src/cli/harness-format.test.ts). typecheck:backend PASS. dprint fmt clean.
Applied this slice: candidate 4 (extracted shared `asObj`/`asStr`/`safeJson`/`asArr` + `JsonObj` into `transcripts/adapters/json-helpers.ts`; opencode-sqlite and omp-jsonl now import shared helpers; bodies confirmed identical, `safeJson` param name only difference). Targeted tests: 22 pass (src/integrations/harness/transcripts/transcripts.test.ts). typecheck:backend PASS. dprint fmt clean.
Applied this slice: candidate 6 (extracted shared `asTrimmedString` into `openwebui-import/value-helpers.ts`; used by tool-function-inventory-support, memory-note-support, knowledge-reembed, knowledge-rag-extractor, folder-tag-support; 5 bodies confirmed semantically identical). Targeted tests: 36 pass (5 suites). typecheck:backend PASS. dprint fmt clean.
Applied this slice: candidate 8 (extracted file-local `clamp(v, lo, hi)` in `src/frontend/alpine/audio-player.ts`; replaced 6 repeated `Math.min(Math.max(...))` sites for 0..1 volume, MIN_SPEED..MAX_SPEED speed, and 0..limit seek; all equivalent). Targeted tests: 16 pass (src/frontend/alpine/audio-player.test.ts). typecheck:backend PASS. dprint fmt clean.
Applied this slice: candidate 7 (extracted shared `cloneRecord` into `src/generation/model-acquisition/clone-record.ts`; service.ts + hf-source.ts now import it; both bodies were identical clone semantics `Object.fromEntries(Object.entries(value))`, not utils.asRecord alias). Targeted tests: 19 pass (hf-source.test.ts, service.test.ts). typecheck:backend PASS. dprint fmt clean.
