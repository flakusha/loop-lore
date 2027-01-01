// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure render helpers for the game-location TUI commands (`/scene`,
 * `/locate`, `/travel`), moved verbatim out of `game-location-commands.ts`
 * so the dispatcher stays under the size budget. The public names are
 * re-exported from `game-location-commands.ts`, so no caller changes.
 */
import { safeJsonStringify, } from "../../utils";
import type { GameLocationRow, GameScene, LatestGameStateView, } from "../game-location-api";

/** Server explorer cap (LOCATION_EXPLORER_MAX in routes/location-explorer.ts). */
export const LOCATION_FEED_CAP = 500;

/** @param row - server row */
export function field(row: GameLocationRow, ...keys: string[]): string {
  for (const key of keys) {
    const value: unknown = row[key];
    if (typeof value === "string" && value) { return value; }
    if (typeof value === "number") { return String(value,); }
  }

  return "";
}

// ── Pure render helpers (unit-tested) ─────────────────────────────────────────

/** @param scene - latest scene snapshot */
export function renderSceneGrid(scene: GameScene,): string {
  const entities = scene.entities ?? [];
  const items = scene.items ?? [];
  const width = scene.grid?.width > 0
    ? scene.grid.width
    : Math.max(0, ...entities.map((e,) => e.x + 1), ...items.map((i,) => i.x + 1),) || 1;

  const height = scene.grid?.height > 0
    ? scene.grid.height
    : Math.max(0, ...entities.map((e,) => e.y + 1), ...items.map((i,) => i.y + 1),) || 1;

  const cells = new Map<string, string>();
  for (const item of items) {
    if (item.x >= 0 && item.y >= 0 && item.x < width && item.y < height) {
      cells.set(`${item.x},${item.y}`, "*",);
    }
  }

  for (const entity of entities) {
    if (entity.x < 0 || entity.y < 0 || entity.x >= width || entity.y >= height) { continue; }
    const key = `${entity.x},${entity.y}`;
    const glyph = (entity.name?.trim()?.[0] ?? entity.kind?.trim()?.[0] ?? "?").toUpperCase();
    cells.set(key, cells.has(key,) ? "#" : glyph,);
  }

  const lines: string[] = [];
  for (let y = 0; y < height; y++) {
    let row = "";
    for (let x = 0; x < width; x++) {
      row += cells.get(`${x},${y}`,) ?? ".";
    }

    lines.push(row,);
  }

  return lines.join("\n",);
}

/** @param latest - latest game-state payload (scene + analysis) */
export function renderScene(latest: LatestGameStateView,): string {
  const scene = latest.state;
  const lines: string[] = [];
  const caption = scene?.caption?.trim() || latest.analysis?.caption?.trim();
  if (caption) { lines.push(`Scene: ${caption}`,); }
  lines.push(renderSceneGrid(scene,),);
  for (const entity of scene?.entities ?? []) {
    lines.push(`${entity.name} (${entity.x},${entity.y})`,);
  }

  for (const item of scene?.items ?? []) {
    lines.push(`* ${item.name} (${item.x},${item.y})`,);
  }

  const analysis = latest.analysis;
  if (analysis) {
    const byId = new Map((scene?.entities ?? []).map((e,) => [e.id, e.name,]),);
    for (const move of analysis.movements ?? []) {
      lines.push(
        `${byId.get(move.entityId,) ?? move.entityId}: (${move.from.x},${move.from.y}) -> (${move.to.x},${move.to.y})`,
      );
    }

    for (const id of analysis.added ?? []) {
      lines.push(`+ ${byId.get(id,) ?? id}`,);
    }

    for (const id of analysis.removed ?? []) {
      lines.push(`- ${id}`,);
    }
  }

  return lines.join("\n",);
}

/** @param rows - metadata-only history rows */
export function renderGameStateHistory(rows: GameLocationRow[],): string {
  if (rows.length === 0) { return "No scene history yet. (Metadata only — no scene payloads.)"; }
  const lines = rows.map((row, index,) =>
    `${index + 1}. ${field(row, "createdAt", "created_at",)} ${field(row, "id",)}`
  );

  lines.push("(Metadata only — timestamps/ids; scene payloads are not listed.)",);
  return lines.join("\n",);
}

/** @param locations - explorer feed rows */
export function renderLocationFeed(locations: GameLocationRow[],): string {
  if (locations.length === 0) { return "No locations in this world yet."; }
  const namesById = new Map(locations.map((row,) => [field(row, "id",), field(row, "name",),]),);
  const lines = locations.map((row, index,) => {
    const kind = field(row, "kind", "location_type", "type",);
    const parentId = field(row, "parent_location_id", "parentId",);
    const parent = parentId
      ? ` — parent: ${field(row, "parent_name", "parentName",) || namesById.get(parentId,) || parentId}`
      : "";

    return `${index + 1}. ${field(row, "name",) || field(row, "id",)}${kind ? ` (${kind})` : ""}${parent} [${
      field(row, "id",)
    }]`;
  },);

  if (locations.length >= LOCATION_FEED_CAP) {
    lines.push(`(First ${LOCATION_FEED_CAP} locations — server cap; more may exist.)`,);
  }

  return lines.join("\n",);
}

/**
 * Breadcrumb text: path ids resolved through the explorer feed names.
 * @param path - /path rows (root-to-leaf, each with `id`)
 * @param namesById - id → display name from the explorer feed
 * @returns joined breadcrumb, falling back to the id per hop
 */
export function renderLocationPath(path: GameLocationRow[], namesById: ReadonlyMap<string, string>,): string {
  return path.map((row,) => {
    const id = field(row, "id",);
    return namesById.get(id,) ?? (field(row, "name",) || id);
  },).filter(Boolean,).join(" > ",);
}

/**
 * Location detail block.
 * @param details - /details payload (location + state + connections + parent)
 * @param breadcrumb - resolved root-to-leaf path text, when available
 * @returns multi-line detail text
 */
export function renderLocationDetails(details: GameLocationRow, breadcrumb?: string,): string {
  const lines: string[] = [];
  const parent = details.parent;
  const parentText = parent !== null && typeof parent === "object"
    ? field(parent as GameLocationRow, "name", "id",)
    : field(details, "parent_location_id",);

  lines.push(`${field(details, "name",) || field(details, "id",)} [${field(details, "id",)}]`,);
  const kind = field(details, "kind", "location_type", "type",);
  if (kind) { lines.push(`Kind: ${kind}`,); }
  if (parentText) { lines.push(`Parent: ${parentText}`,); }
  const description = field(details, "description",);
  if (description) { lines.push(description,); }
  const connections = Array.isArray(details.connections,) ? details.connections as GameLocationRow[] : [];
  if (connections.length > 0) {
    lines.push(`Connected: ${connections.map((c,) => field(c, "name", "id",)).join(", ",)}`,);
  }

  const state = details.state;
  if (state !== null && typeof state === "object") {
    const row = state as GameLocationRow;
    const bits = [
      field(row, "time_of_day",),
      field(row, "weather",),
      field(row, "atmosphere",),
    ].filter(Boolean,);

    if (bits.length > 0) { lines.push(`State: ${bits.join(" · ",)}`,); }
  }

  if (breadcrumb) { lines.push(`Path: ${breadcrumb}`,); }
  return lines.join("\n",);
}

/** @param edges - edge rows touching one location (both directions) */
export function renderLocationEdges(edges: GameLocationRow[],): string {
  if (edges.length === 0) { return "No edges from here."; }
  return edges.map((row, index,) => {
    const hours = field(row, "game_hours", "gameHours",);
    const cost = row.cost;
    const costText = cost !== null && typeof cost === "object" && Object.keys(cost,).length > 0
      ? ` cost=${safeJsonStringify(cost,)}`
      : "";

    return `${index + 1}. ${field(row, "from_id", "fromId",)} -> ${field(row, "to_id", "toId",)} (${
      field(row, "mode",)
    })${hours ? ` ${hours}h` : ""}${costText}`;
  },).join("\n",);
}
