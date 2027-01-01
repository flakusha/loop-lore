// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Wire types and transcript formatters for `/game-state` and `/location-state`. */

/** Entity token of a persisted game-state snapshot (fields read here). */
export interface GameStateEntity {
  id: string;
  name: string;
  kind: string;
  x: number;
  y: number;
}

/** Snapshot payload of GET /api/v1/chats/:id/game-state. */
export interface GameStateSnapshot {
  grid: { width: number; height: number };
  entities: GameStateEntity[];
  items?: ReadonlyArray<unknown>;
  caption?: string;
  mapId?: string;
  originX?: number;
  originY?: number;
  cellSize?: number;
}

/** Per-entity movement between persisted states. */
export interface GameStateMovement {
  entityId: string;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

/** Movement diff of latest vs previous state. */
export interface GameStateAnalysis {
  movements: GameStateMovement[];
  added: string[];
  removed: string[];
  caption?: string;
}

/** Latest persisted state + diff (the `data` arm of the response). */
export interface GameStateLatest {
  messageId: string | null;
  createdAt: string;
  state: GameStateSnapshot;
  analysis: GameStateAnalysis | null;
}

/** Grid -> map binding served next to the snapshot. */
export interface GameStateBinding {
  mapId: string;
  originX: number;
  originY: number;
  cellSize: number;
}

/** Full body of GET /api/v1/chats/:id/game-state. */
export interface GameStateLatestResponse {
  data: GameStateLatest;
  binding: GameStateBinding | null;
}

/** Row of GET /api/v1/chats/:id/game-states. */
export interface GameStateHistoryRow {
  id: string;
  messageId: string | null;
  createdAt: string;
}

/** Full body of GET /api/v1/chats/:id/game-states. */
export interface GameStateHistoryResponse {
  data: GameStateHistoryRow[];
}

/** Location text-state row returned by GET/PUT /api/v1/locations/:id/state. */
export interface LocationStateRow {
  id?: string;
  location_id?: string;
  world_id?: string;
  weather?: string | null;
  time_of_day?: string | null;
  atmosphere?: string | null;
  description_override?: string | null;
  npcs_present?: string | null;
  items_available?: string | null;
  hazards?: string | null;
  updated_at?: string;
}

/** String fields the location-state PUT accepts from this command. */
export const LOCATION_STATE_FIELDS = ["weather", "time_of_day", "atmosphere", "description_override",] as const;

/** One updatable location-state string field. */
export type LocationStateField = typeof LOCATION_STATE_FIELDS[number];

/** Render the latest snapshot section. */
export function formatLatest(latest: GameStateLatest, binding: GameStateBinding | null,): string[] {
  const { state, analysis, } = latest;
  const header = [
    `grid: ${state.grid.width}x${state.grid.height}`,
    `entities: ${state.entities.length}`,
  ];

  if (state.items !== undefined) { header.push(`items: ${state.items.length}`,); }
  if (state.caption) { header.push(`caption: ${state.caption}`,); }

  const lines = [
    header.join(" | ",),
    `captured: ${latest.createdAt} (message ${latest.messageId ?? "(none)"})`,
  ];

  if (analysis === null) {
    lines.push("movement: (no previous state)",);
  } else {
    lines.push(
      `movement: ${analysis.movements.length} | added: ${analysis.added.length} | removed: ${analysis.removed.length}`,
    );

    for (const move of analysis.movements) {
      lines.push(`- ${move.entityId}: (${move.from.x},${move.from.y}) -> (${move.to.x},${move.to.y})`,);
    }

    if (analysis.added.length > 0) { lines.push(`added: ${analysis.added.join(", ",)}`,); }
    if (analysis.removed.length > 0) { lines.push(`removed: ${analysis.removed.join(", ",)}`,); }
  }

  if (binding !== null) {
    lines.push(
      `binding: map ${binding.mapId} origin (${binding.originX},${binding.originY}) cell ${binding.cellSize}`,
    );
  }

  return lines;
}

/** Render the recent history section. */
export function formatHistory(rows: GameStateHistoryRow[],): string[] {
  if (rows.length === 0) { return ["history: (none)",]; }
  return [
    `history (${rows.length}):`,
    ...rows.map((row,) => `- ${row.createdAt} (message ${row.messageId ?? "(none)"}) ${row.id}`),
  ];
}

/** Render one location-state row for reads and updates. */
export function formatLocationState(locationId: string, row: LocationStateRow,): string {
  const lines = [
    `Location state — ${locationId}`,
    `location: ${row.location_id ?? locationId}`,
    `weather: ${row.weather ?? "(unset)"}`,
    `time_of_day: ${row.time_of_day ?? "(unset)"}`,
    `atmosphere: ${row.atmosphere ?? "(unset)"}`,
    `description_override: ${row.description_override ?? "(unset)"}`,
    `npcs_present: ${row.npcs_present ?? "(unset)"}`,
    `items_available: ${row.items_available ?? "(unset)"}`,
    `hazards: ${row.hazards ?? "(unset)"}`,
  ];

  if (row.updated_at) { lines.push(`updated: ${row.updated_at}`,); }
  return lines.join("\n",);
}
