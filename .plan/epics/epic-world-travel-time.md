<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Epic: World Travel & Time

**Overview:** (see sections below)


**Status:** In Progress
**Priority:** High
**Effort:** High
**Type:** Feature Epic
**Tags:** world, travel, time, weather, location
**Parent Epic:** World & Locations (epic-world-locations.md)

## Summary

World conditions, weather/time/season systems, travel mechanics, and random location generation for loop-lore.

## Sub-Epic of

Part of the **World & Locations** mega-epic. See parent epic for full scope and slicing rationale.

## Scope

- World data model (shared core, implemented here first)
- World conditions (weather, time of day, season)
- Travel mechanics (movement between locations)
- Random location generation
- Environmental modifiers for combat and exploration

## Key Integrations

- Battle System: weather/terrain combat modifiers
- NPC System: NPC behavior affected by conditions
- Exploration: random encounters based on location/weather
- Faction System: weather affects faction territories

## Tasks

- [x] Design world data model (worlds/world_states/world_timeline tables)
- [x] Implement world conditions system (verified 2027-01-01 — `src/worlds/conditions.ts` + `conditions-rules.ts` + `conditions-store.ts`; routes `src/routes/worlds/world-conditions-routes.ts` + SSE `world-stream.ts`; `world_conditions` table, migration 002)
- [ ] Implement world style system — no world style column/service in `src/`; wizard `style` field only
- [ ] Implement random location generation — no generator in `src/`; fractal panel is manual tree authoring (`src/frontend/alpine/fractal-locations.ts`)
- [x] Implement distance calculation system
- [x] Implement travel time estimation
- [x] Implement travel mechanics (verified 2027-01-01 — `location_edges` modes `walk|ride|fly|teleport|port-gate|free-jump` enforced in `src/locations/edge-travel.ts`; party walking `src/rpg/world-travel/travel.ts`)
- [x] Implement travel hazards and encounters (verified 2027-01-01 — arrival encounter roll `src/locations/travel-encounters.ts` called from `src/locations/travel-engine.ts:230`; `location_states.hazards` surfaced by `src/routes/worlds/travel-status.ts`; hazard effects themselves are display-only)
- [x] Implement fast travel unlock system (verified 2027-01-01 — `src/locations/fast-travel.ts` `isFastTravelLocked` via `location_edges.requires_discovery` + `location_discovery` latch, called at `src/routes/chats/extras.ts:112`)
- [x] Implement travel resource consumption (verified 2027-01-01 — per-world fractional action ledger `src/rpg/world-travel/budget.ts` `world_travel_budget`, charged before party walk/NPC migration in `travel.ts`/`migration.ts`; not food/water inventory resources)
- [x] Implement time tracking system (story TimeAdvancement handlers advance location_states.time_of_day; world clock driver `src/worlds/conditions.ts` `runConditionsTick` from `src/worlds/timescale.ts`)
- [ ] Implement quest-based time progression — no time-tracking config/mode in `src/`; quest-engine only has deadline expiry
- [ ] Implement message-based time progression (time attack) — no message-count time tracking in `src/`
- [ ] Implement transfer-based time progression — no transfer-driven world clock advance in `src/`
- [ ] Implement global objectives with time limits — no global-objective model in `src/`
- [x] Implement day/night cycle effects (verified 2027-01-01 — `TIME_OF_DAY` periods + `timeOfDayAt` in `src/worlds/conditions-rules.ts`, temperature swing by time of day, `isNight` in `src/frontend/alpine/weather-icons.ts`; combat/exploration consumers not yet wired beyond weather/season labels)
- [x] Implement seasonal changes (verified 2027-01-01 — `seasonAt`/`SEASON_LENGTH_DAYS` rolls seasons in `src/worlds/conditions.ts`; `seasonAt` consumed by `src/rpg/bestiary-repopulation.ts`)
- [x] Implement time-limited quests/events (verified 2027-01-01 — deadline expiry in `src/story/quest-engine/lifecycle.ts:211`)
- [x] Implement travel-based random encounters (verified 2027-01-01 — `maybeAutoTriggerTravelEncounter` rolls with `triggerType: "travel_based"`, gated by `assistant.encounterTriggerChance`/`encounterCooldownMinutes`, `src/locations/travel-encounters.ts`)
- [ ] Implement time-limited locations — no expiry field/check on `locations` or `location_states` in `src/`
- [x] Create world management UI (worlds pages shipped)
- [x] Create location explorer UI (shipped — Alpine location-explorer)
- [x] Create travel UI (verified 2027-01-01 — `src/frontend/alpine/travel-interface.ts` mixin + `src/components/world-travel-panel.html`; ETA estimates + chat move + travel status)
- [x] Create time tracking UI (verified 2027-01-01 — `src/frontend/alpine/time-weather.ts` mixin + `src/components/world-conditions-panel.html`; display-only, no GM time controls, see hard-scope header)
- [x] Write tests for world system (verified 2027-01-01 — `src/worlds/conditions.test.ts`, `src/locations/travel-engine.test.ts`, `src/locations/fast-travel.test.ts`, `src/rpg/world-travel/{travel,budget,walk,simulation}.test.ts`, `src/frontend/alpine/{travel-interface,time-weather}.test.ts`)

## Implemented (verified 2026-10-08)

- **Tables:** `travel_parties`, `world_travel_budget`, `npc_migrations` (migration 040); `travel_routes`, `travel_route_stops`, `location_discovery`, `world_event_log` (migration 041).
- **Modules:** `src/rpg/world-travel/` (`travel`, `budget`, `migration`, `walk`); `src/locations/travel-engine.ts` + `tree.ts`; `src/routes/worlds/fractal-travel-routes.ts` + `fractal-locations-routes.ts`.
- **Time tracking:** `location_states.time_of_day` advanced by story TimeAdvancement handlers (`src/story/events/application/handlers.ts:139-151`).
- **Weather:** world conditions engine shipped (`src/worlds/conditions.ts`, deterministic `conditions-rules.ts`, `world_conditions` table migration 002, `src/routes/worlds/world-conditions-routes.ts`, SSE `world-stream.ts`); legacy narrative column on world/location state and battle-only `CombatWeather` remain separate.

## Design

### Time Tracking System

```typescript
interface WorldTimeTracking {
  mode: "quest_execution" | "message_count" | "transfers_only" | "real_time";
  currentTime: WorldTime;
  timeScale: number; // 1 real second = X world minutes
  questTimeTracking: QuestTimeTracking;
  messageTimeTracking: MessageTimeTracking;
  globalObjectives: GlobalObjective[];
}

interface WorldTime {
  day: number;
  hour: number;
  minute: number;
  season: Season;
  year: number;
}

interface QuestTimeTracking {
  mainQuestTime: number; // total time spent on main quests
  sideQuestTime: number; // total time spent on side quests
  activeQuestTime: number; // time on current quest
  questTimeLimits: Map<string, number>; // quest ID → time limit
}

interface MessageTimeTracking {
  messagesPerTimeUnit: number; // messages = time progression
  transferTimeOnly: boolean; // only count transfers
  timeAttackMode: boolean; // time attack mode
  messageThreshold: number; // messages before time advances
}

interface GlobalObjective {
  id: string;
  name: string;
  description: string;
  timeLimit?: number; // world time seconds
  progress: number; // 0-100
  completed: boolean;
  consequences: ObjectiveConsequence[];
}
```

### Travel System

```typescript
interface TravelSystem {
  distanceMatrix: DistanceMatrix;
  travelModes: TravelMode[];
  fastTravel: FastTravelSystem;
  travelHazards: TravelHazard[];
  travelResources: TravelResource[];
}

interface DistanceMatrix {
  // Location A → Location B → distance in world units
  distances: Map<string, Map<string, number>>;
  // Travel time calculation
  calculateTravelTime(from: string, to: string, mode: TravelMode,): number;
}

interface TravelMode {
  id: string;
  name: string;
  speed: number; // world units per hour
  requirements: TravelRequirement[];
  hazards: string[]; // hazard IDs
  resourceCost: TravelResourceCost;
}

interface FastTravelSystem {
  unlockedLocations: string[]; // location IDs
  unlockRequirements: Map<string, UnlockRequirement>;
  travelCost: Map<string, number>; // location ID → cost
  cooldown: Map<string, number>; // location ID → cooldown seconds
}

interface TravelHazard {
  id: string;
  name: string;
  type: "environmental" | "enemy" | "obstacle" | "event";
  chance: number; // 0-1
  effect: HazardEffect;
  avoidance: AvoidanceMethod;
}

interface TravelResource {
  id: string;
  name: string;
  type: "food" | "water" | "stamina" | "fuel" | "money";
  consumptionRate: number; // per world unit traveled
  replenishMethod: string;
}
```

```typescript
interface TravelEncounter extends RandomEncounter {
  travelPhase: "departure" | "journey" | "arrival";
  distanceTrigger: number; // world units traveled
  locationProximity: string; // near which location
  travelRisk: number; // 0-100
}
```

## Dependencies

- **Parent hub:** `epic-world-locations.md` — owns the shared World/Location core data model.
- **Sibling order:** first in sequencing (core infrastructure); `epic-world-npcs.md` depends on this for placement, `epic-world-encounters.md` reuses travel-based encounter triggers.
- **Extension:** `epic-worlds-extension.md` — `src/worlds/timescale.ts` (createTimescaleService) advances the world clock; `epic-world-management-ui.md` owns the travel UI and time/weather widgets that surface this epic's outputs.
- **Divine:** `epic-world-shaping-divine.md` — world-shaping actions (raise mountains, summon storms) can mutate world conditions that this epic tracks.

## Open Questions

- Default time-tracking mode (real-time vs accelerated)
- How do world conditions persist between sessions?
- Seasonal cycle length and reset logic
