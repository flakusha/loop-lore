// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * CanvasScene read-model schemas (P0).
 *
 * The scene payload is additive-only: `schemaVersion` stays 1 while optional
 * fields are added; a breaking change bumps it. `objects` stays empty in P0
 * until the P1 authored-objects table lands.
 */

import { t, } from "elysia";
import { GameStateAnalysisSchema, GameStateSchema, } from "./world-state";

/** Chat grid -> map binding served next to the scene. */
export const CanvasSceneBindingSchema = t.Object({
  mapId: t.String(),
  originX: t.Number(),
  originY: t.Number(),
  cellSize: t.Number(),
},);

/** Bound world map; `tileUrl` is a time-limited signed URL or null. */
export const CanvasSceneMapSchema = t.Object({
  id: t.String(),
  name: t.String(),
  width: t.Number(),
  height: t.Number(),
  tileAssetId: t.Union([t.String(), t.Null(),],),
  tileUrl: t.Union([t.String(), t.Null(),],),
},);

/** Zone rectangle as exposed by the map zone routes. */
export const CanvasSceneZoneSchema = t.Object({
  id: t.String(),
  mapId: t.String(),
  locationId: t.Union([t.String(), t.Null(),],),
  name: t.String(),
  zoneType: t.String(),
  x: t.Number(),
  y: t.Number(),
  width: t.Number(),
  height: t.Number(),
  z: t.Number(),
  metadata: t.Record(t.String(), t.Any(),),
},);

/** Full CanvasScene view-model served by GET /chats/:id/canvas-scene. */
export const CanvasSceneSchema = t.Object({
  schemaVersion: t.Literal(1,),
  chatId: t.String(),
  binding: t.Union([CanvasSceneBindingSchema, t.Null(),],),
  map: t.Union([CanvasSceneMapSchema, t.Null(),],),
  zones: t.Array(CanvasSceneZoneSchema,),
  state: t.Union([GameStateSchema, t.Null(),],),
  analysis: t.Union([GameStateAnalysisSchema, t.Null(),],),
  objects: t.Array(t.Unknown(),),
},);