// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World/story state route validation schemas.
 */

import { t, } from "elysia";
import { OptionalId, } from "./primitives";

// ── Story states schemas ──────────────────────────────────

// turnId/messageId land in FK columns (world_states.trigger_turn_id →
// story_turns.id, trigger_message_id → messages.id), so they take the shared
// UUID id envelope.
export const WorldStateCreateBody = t.Object({
  turnId: OptionalId,
  messageId: OptionalId,
  description: t.Optional(t.String({ maxLength: 5000, },),),
},);

// JSON blob caps. The handlers stringify these blobs verbatim and every reader
// parses them back (story-events-types.ts): NPC blobs as objects, location
// blobs as string lists. The wire shape mirrors the reader, with the record /
// list envelopes the settings and batch bodies already use.
const MAX_JSON_BLOB_PROPERTIES = 256;
const MAX_JSON_LIST_ITEMS = 200;
const MAX_JSON_LIST_ITEM = 255;

/** Free-form JSON object: values stay untyped, the property count is capped. */
const JsonObjectBlob = t.Record(
  t.String(),
  t.Unknown(),
  { maxProperties: MAX_JSON_BLOB_PROPERTIES, },
);

/** JSON list of short strings (present NPCs, available items, hazards). */
const JsonStringListBlob = t.Array(
  t.String({ maxLength: MAX_JSON_LIST_ITEM, },),
  { maxItems: MAX_JSON_LIST_ITEMS, },
);

// The PUT handlers read these exact fields (handlers.ts intFields/strFields/
// jsonFields + locationId); the schema mirrors them so an unrelated body
// (e.g. the old state_key/state_value shape) is rejected with 422 instead of
// silently no-oping while still bumping updated_at.
export const NpcStateBody = t.Object({
  health: t.Optional(t.Integer(),),
  mentalState: t.Optional(t.String({ maxLength: 500, },),),
  knowledge: t.Optional(JsonObjectBlob,),
  relationships: t.Optional(JsonObjectBlob,),
  schedule: t.Optional(JsonObjectBlob,),
  locationId: t.Optional(t.String({ format: "uuid", },),),
}, { minProperties: 1, },);

// handleLocationState reads description_override/atmosphere/time_of_day/
// weather strings and npcsPresent/itemsAvailable/hazards JSON payloads.
export const LocationStateBody = t.Object({
  description_override: t.Optional(t.String({ maxLength: 5000, },),),
  atmosphere: t.Optional(t.String({ maxLength: 500, },),),
  time_of_day: t.Optional(t.String({ maxLength: 200, },),),
  weather: t.Optional(t.String({ maxLength: 200, },),),
  npcsPresent: t.Optional(JsonStringListBlob,),
  itemsAvailable: t.Optional(JsonStringListBlob,),
  hazards: t.Optional(JsonStringListBlob,),
}, { minProperties: 1, },);

// ── Game state (2D canvas) schemas ────────────────────────

/** Entity token on the tactical grid. */
export const GameStateEntitySchema = t.Object({
  id: t.String({ minLength: 1, },),
  name: t.String({ minLength: 1, maxLength: 255, },),
  kind: t.Union([
    t.Literal("pc",),
    t.Literal("npc",),
    t.Literal("enemy",),
    t.Literal("object",),
  ],),
  x: t.Integer(),
  y: t.Integer(),
  color: t.Optional(t.String({ maxLength: 32, },),),
  label: t.Optional(t.String({ maxLength: 255, },),),
},);

/** Item marker on the tactical grid. */
export const GameStateItemSchema = t.Object({
  id: t.String({ minLength: 1, },),
  name: t.String({ minLength: 1, maxLength: 255, },),
  x: t.Integer(),
  y: t.Integer(),
},);

/**
 * Spatial snapshot of the scene, emitted by the LLM in a fenced
 * ```game-state JSON block. Coordinates are integer cells, origin top-left.
 */
export const GameStateSchema = t.Object({
  grid: t.Object({
    width: t.Integer({ minimum: 1, },),
    height: t.Integer({ minimum: 1, },),
  },),
  entities: t.Array(GameStateEntitySchema,),
  items: t.Optional(t.Array(GameStateItemSchema,),),
  caption: t.Optional(t.String({ maxLength: 5000, },),),
  // Optional grid -> world binding (src/game-state/grid-transform.ts). Absent
  // keeps the historical bare-cell grid; malformed values fail closed at read
  // time, so no write-time rejection is needed here.
  mapId: t.Optional(t.String({ minLength: 1, },),),
  originX: t.Optional(t.Number(),),
  originY: t.Optional(t.Number(),),
  cellSize: t.Optional(t.Number(),),
},);

/** Per-entity movement between two persisted states. */
export const GameStateMovementSchema = t.Object({
  entityId: t.String({ minLength: 1, },),
  from: t.Object({ x: t.Integer(), y: t.Integer(), },),
  to: t.Object({ x: t.Integer(), y: t.Integer(), },),
},);

/** Diff of latest vs previous persisted state for the chat. */
export const GameStateAnalysisSchema = t.Object({
  movements: t.Array(GameStateMovementSchema,),
  added: t.Array(t.String({ maxLength: 255, },),),
  removed: t.Array(t.String({ maxLength: 255, },),),
  caption: t.Optional(t.String({ maxLength: 5000, },),),
},);
