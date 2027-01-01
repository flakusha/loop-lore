<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Chat Backgrounds — Static/Dynamic with Location Sync

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** Low
**Effort:** Med–High
**Epic:** epic-chat-transfer-location
**Related:** TASK-dynamic-avatars-dota-style, TASK-emotion-intent-detection

## Summary

Immersive chat backgrounds that change based on character location, conversation context, and user action. Static images for performance, dynamic animations for immersion.

## Rationale

- Backgrounds establish setting/mood (forest, castle, spaceship)
- Location-aware backgrounds sync with world/location system
- Dynamic backgrounds react to action (combat → intense, rest → calm)
- Parallax/scroll effects add depth without 3D complexity

## Architecture

### Background Types

| Type     | Description         | Performance | Use Case                           |
| -------- | ------------------- | ----------- | ---------------------------------- |
| Static   | Single image        | Low         | Default, low-end devices           |
| Parallax | Multi-layer scroll  | Med         | Depth effect on scroll             |
| Animated | CSS/WebGL animation | Med–High    | Weather, time-of-day               |
| Video    | Looping video       | High        | Cinematic moments                  |
| Particle | Shader-based        | Med         | Ambient effects (rain, snow, fire) |

### Location Sync

```
World System:
  world → locations → sub-locations
    ↓
Background Mapping:
  location_id → background_id (static or dynamic)
    ↓
Chat Context:
  current_location → active background
  location_change → background transition
```

### Action Sync

| Action      | Background Effect            |
| ----------- | ---------------------------- |
| Exploration | Calm, ambient                |
| Combat      | Intense, red tint, shake     |
| Dialogue    | Neutral, character-focused   |
| Discovery   | Flash, particle burst        |
| Rest        | Dim, warm tones              |
| Travel      | Parallax scroll, motion blur |

## Background Data Model

```typescript
interface ChatBackground {
  id: string;
  name: string;
  type: "static" | "parallax" | "animated" | "video" | "particle";
  locationId?: string; // Tied to world location
  assetId?: string; // Static/video asset
  animationConfig?: AnimationConfig;
  particles?: ParticleConfig;
  priority: number; // Conflict resolution
  conditions?: BackgroundCondition[];
}

interface AnimationConfig {
  type: "css" | "webgl";
  keyframes: string; // CSS animation or shader code
  duration: number; // ms
  loop: boolean;
}

interface ParticleConfig {
  type: "rain" | "snow" | "fire" | "dust" | "magic" | "custom";
  intensity: number; // 0-1
  color?: string;
  speed?: number;
}

interface BackgroundCondition {
  type: "location" | "action" | "time" | "emotion" | "custom";
  value: string;
  operator: "equals" | "contains" | "gt" | "lt";
}
```

## Tasks

### Phase 1: Schema & CRUD

- [x] Create `chat_backgrounds` table (id, name, type, location_id, asset_id, config, priority)
- [ ] Create `chat_background_assignments` table (chat_id, background_id, conditions)
- [ ] Add CRUD endpoints: `GET/POST/PUT/DELETE /api/backgrounds`
- [x] Add chat assignment: `POST /api/chats/:id/background`
- [ ] Seed default backgrounds (forest, castle, city, space, underwater)

### Phase 2: Static Backgrounds

- [ ] Implement background image serving (optimized, WebP/AVIF)
- [x] Add background selector in chat settings
- [ ] Add background preview in character editor
- [x] Implement fallback chain (location → world → default)

### Phase 3: Parallax System

- [ ] Create `src/frontend/background/parallax-renderer.ts`
- [ ] Multi-layer scroll (foreground, midground, background)
- [ ] Mouse/touch parallax effect
- [ ] Scroll-based depth animation
- [ ] Performance: requestAnimationFrame, will-change hints

### Phase 4: Dynamic Backgrounds

- [ ] CSS animation backgrounds (rain, snow, fog)
- [ ] Particle system for ambient effects (reuse from TASK-dynamic-avatars)
- [ ] Time-of-day lighting (morning → noon → evening → night)
- [ ] Weather sync (if world has weather system)

### Phase 5: Location & Action Sync

- [x] Wire background to chat location state
- [x] Auto-switch background on location change
- [x] Smooth transition (crossfade, wipe, fade)
- [ ] Action-based effects (combat shake, discovery flash)
- [ ] Group chat: location-based background for each participant

### Phase 6: Performance & Polish

- [x] Preload next location background
- [ ] Lazy-load heavy backgrounds (video, WebGL)
- [ ] Low-end fallback (disable particles, parallax)
- [ ] Background cache (IndexedDB for offline)
- [x] Accessibility: prefers-reduced-motion support

## Files to Create

- `src/db/schema-backgrounds.ts` — background tables
- `src/routes/backgrounds.ts` — CRUD endpoints
- `src/frontend/background/parallax-renderer.ts` — parallax engine
- `src/frontend/background/particle-system.ts` — ambient effects (reuse)
- `src/frontend/background/transition-manager.ts` — crossfade/wipe
- `src/frontend/background/styles.css` — background container

## Files to Modify

- `src/db/schema.ts` — add background tables
- `src/db/migrations/` — migration
- `src/views/chat.html` — background container
- `src/frontend/alpine/chat.ts` — location state binding
- `src/routes/worlds.ts` — location-background linking

## Performance

| Type           | Target  | Notes                 |
| -------------- | ------- | --------------------- |
| Static load    | < 200ms | WebP/AVIF, lazy       |
| Parallax FPS   | 30+     | requestAnimationFrame |
| Particle count | < 100   | Ambient only          |
| Transition     | < 500ms | Crossfade             |
| Memory         | < 50MB  | Cache, dispose        |

## Risk

Med–High — multiple rendering modes, performance concerns, location system integration, group chat complexity.

## Inspiration

- Dota 2: hero-specific backgrounds with ambient effects
- Visual novels: location-based scene backgrounds
- Discord: custom chat themes (static only)
- Genshin Impact: dynamic weather/time backgrounds


## Current implementation

- `src/db/migrations/005_chat.ts`, `src/db/schema-core.ts` — `chat_backgrounds` and `chat_background_assignments` tables.
- `src/routes/chat-backgrounds/catalog.ts` — catalog list/create endpoints (`GET/POST /api/backgrounds`).
- `src/routes/chat-backgrounds/assignment.ts` — per-chat background assignment (`GET/POST/DELETE /api/chats/:id/background`).
- `src/routes/chat-backgrounds/service.ts` — fallback resolution (`resolveChatBackground`: location → world default (`world_id`, migration 069) → same-world location → global → any-row catch-all), `getChatBackground` (`resolved_from: "location" | "world" | "global"` by row scope), and `autoSyncChatBackground` (writes the resolved row as the chat assignment).
- `src/routes/chats/extras.ts` — `writeChatLocation` calls `autoSyncChatBackground` on location change.
- `src/routes/chat-backgrounds.test.ts` — route and fallback tests.
- `src/frontend/alpine/chat-backgrounds.ts` — background state, API wiring, preload + 200ms crossfade via `swapBackground`, reduced-motion instant swap.
- `src/frontend/alpine/chat-backgrounds.test.ts` — frontend background state and transition tests.
- `src/frontend/alpine/chat/location-ambience.ts` — existing location mood/ambience tokens (the only time-of-day/weather-derived styling).
- `src/views/chat.html` — backdrop container with `chat-background-backdrop-fading` class binding.
- `src/public/css/app.css` — backdrop transition and `prefers-reduced-motion` override.
- `src/components/chat/background-panel.html` — chat background selection UI with catalog thumbnails.
- `native/loop-lore-egui/src/api.rs` — `ChatBackground`, `parse_chat_background`, `chat_background_url`, `asset_raw_url` plus four tests.
- `native/loop-lore-egui/src/app.rs` — egui background state, fetch on chat open and stream Done, backdrop painting, static-only gating.

## Known gaps / not implemented

- World-tier fallback is implemented as a superset of the landed gaps scheme: location → world default (`chat_backgrounds.world_id`, migration 069) → same-world location scan → global (`location_id`/`world_id` NULL) → any-row catch-all.
- `chat_background_assignments.conditions`: the table stores only `(id, chat_id, background_id, created_at)`; conditional backgrounds are not implemented.
- Catalog CRUD: only `GET`/`POST /api/backgrounds` exist; `PUT`/`DELETE` are not implemented.
- Default background seeds (forest, castle, city, space, underwater): no seed data exists.
- Background image optimization (WebP/AVIF): backgrounds are served through the existing raw-asset route with no transcode or resize step.
- Character-editor background preview: not implemented.
- Parallax (Phase 3): no `parallax-renderer.ts`, multi-layer scroll, pointer parallax, or scroll depth animation.
- Dynamic backgrounds (Phase 4): no CSS rain/snow/fog animations and no particle system; time-of-day lighting and weather sync are limited to the existing `location-ambience.ts` mood-token mapping, with no expanded lighting or world-weather integration.
- Action-based effects (combat shake, discovery flash): not implemented.
- Group-chat per-participant backgrounds: not implemented.
- Heavy background lazy-loading (video, WebGL) and low-end fallback toggles: not implemented (no video/WebGL or particle/parallax renderers exist).
- Offline background cache (IndexedDB): not implemented.
- egui wasm typecheck: `app.rs` changes are rustfmt/clippy-host/manual-API-review only; wasm32-unknown-unknown std is missing and rustup is absent in this environment.

## Notes

- Status note (migrated from the **Status:** line): location-sync scope
