// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 295
// Cohesive /game-state and /location-state TUI command surface; both commands share the same state wire contract.

/**
 * Client-side TUI commands for the scene grid and location explorer/travel:
 * `/scene`, `/locate`, `/travel`. Dispatched from chat input like the
 * RPG-world verbs in rpg-world-commands.ts.
 */
import { safeJsonStringify, } from "../../utils";
import {
  type GameLocationResult,
  type GameLocationRow,
  type GameScene,
  type LatestGameStateView,
  listLocationEdges,
  loadGameState,
  loadGameStateHistory,
  loadLocationDetails,
  loadLocationExplorer,
  loadLocationPath,
  resolveChatLocationId,
  travelToLocation,
} from "../game-location-api";
import { getChatWorldId, } from "../rpg-world-api";
import type { CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Slash descriptors for the game-location verbs (orchestrator wires these in). */
export const GAME_LOCATION_COMMANDS: CommandDescriptor[] = [
  { name: "scene", descriptionKey: "commands.scene", },
  { name: "locate", descriptionKey: "commands.locate", },
  { name: "travel", descriptionKey: "commands.travel", },
];

const GAME_LOCATION_NAMES: Record<string, true> = { scene: true, locate: true, travel: true, };

/** Server explorer cap (LOCATION_EXPLORER_MAX in routes/location-explorer.ts). */
export const LOCATION_FEED_CAP = 500;

/** @param host - chat widget host */
function system(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** Render one result as a system row (or an error line). */
function report<T,>(host: ChatHost, result: GameLocationResult<T>, format: (data: T,) => string,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  system(host, format(result.data,),);
}

/** @param row - server row */
function field(row: GameLocationRow, ...keys: string[]): string {
  for (const key of keys) {
    const value: unknown = row[key];
    if (typeof value === "string" && value) { return value; }
    if (typeof value === "number") { return String(value,); }
  }

  return "";
}

/** @param args - tokens after the verb */
function hasConfirm(args: string[],): boolean {
  return args[args.length - 1] === "confirm";
}

/**
 * Resolve the active chat's world id (via rpg-world-api, not duplicated here).
 * @param host - chat widget host
 * @returns world id, or null after reporting the error
 */
async function worldIdFor(host: ChatHost,): Promise<string | null> {
  const result = await getChatWorldId({ chatId: host.chatId ?? "", sessionToken: host.sessionToken, },);
  if (!result.ok) {
    host.showError(result.error,);
    return null;
  }

  if (!result.data) {
    host.showError("This chat has no world. Open a chat in a world first.",);
    return null;
  }

  return result.data;
}

/**
 * Resolve the active chat's current location id.
 * @param host - chat widget host
 * @returns location id, or null (error already reported when the call failed)
 */
async function currentLocationFor(host: ChatHost,): Promise<string | null> {
  const result = await resolveChatLocationId({ chatId: host.chatId ?? "", sessionToken: host.sessionToken, },);
  if (!result.ok) {
    host.showError(result.error,);
    return null;
  }

  return result.data;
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

// ── Dispatch ──────────────────────────────────────────────────────────────────

/**
 * Handle the scene/locate/travel slash verbs.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param text - trimmed input starting with `/`
 * @returns true when the text was one of these commands
 */
export async function dispatchGameLocationCommand(host: ChatHost, text: string,): Promise<boolean> {
  const parts = text.trim().split(/\s+/,).filter(Boolean,);
  const name = parts[0]?.slice(1,) ?? "";
  if (GAME_LOCATION_NAMES[name] !== true) { return false; }
  if (!host.chatId) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  const token = host.sessionToken;
  const chatId = host.chatId;
  const rest = parts.slice(1,);

  if (name === "scene") {
    if (rest[0] === "history") {
      const result = await loadGameStateHistory({ chatId, sessionToken: token, },);
      report(host, result, (rows,) => renderGameStateHistory(rows,),);
      return true;
    }

    if (rest.length > 0) {
      host.showError("Usage: /scene [history]",);
      return true;
    }

    const result = await loadGameState({ chatId, sessionToken: token, },);
    if (!result.ok && result.status === 404) {
      system(host, "No scene state here yet — nothing has been staged for this location.",);
      return true;
    }

    report(host, result, (latest,) => renderScene(latest,),);
    return true;
  }

  if (name === "travel") {
    // Confirm gate first: no fetch at all without the trailing token.
    if (rest.length < 3 || !hasConfirm(rest,)) {
      host.showError("Usage: /travel <toId> <mode> confirm",);
      return true;
    }

    const [toId, mode,] = rest;
    const worldId = await worldIdFor(host,);
    if (!worldId) { return true; }
    const locId = await currentLocationFor(host,);
    if (!locId) {
      host.showError("Usage: /travel <toId> <mode> confirm — current location unknown for this chat.",);
      return true;
    }

    const result = await travelToLocation({
      worldId,
      locId,
      toId: toId ?? "",
      mode: mode ?? "",
      sessionToken: token,
    },);

    report(
      host,
      result,
      (out,) => `Travelled to ${out.toId} (${out.mode}) — gold charged: ${out.goldCharged ?? "none"}.`,
    );

    return true;
  }

  // name === "locate"
  const worldId = await worldIdFor(host,);
  if (!worldId) { return true; }

  if (rest[0] === "edges") {
    const locId = rest[1] ?? await currentLocationFor(host,);
    if (!locId) {
      host.showError(
        "Usage: /locate edges — current location unknown for this chat; open a located chat or pass an id: /locate edges <locId>",
      );

      return true;
    }

    const result = await listLocationEdges({ worldId, locId, sessionToken: token, },);
    report(host, result, (edges,) => renderLocationEdges(edges,),);
    return true;
  }

  if (rest.length === 0) {
    const result = await loadLocationExplorer({ worldId, sessionToken: token, },);
    report(host, result, (feed,) => renderLocationFeed(feed.locations,),);
    return true;
  }

  const locId = rest[0] ?? "";
  const detailsResult = await loadLocationDetails({ worldId, locId, sessionToken: token, },);
  const pathResult = await loadLocationPath({ worldId, locId, sessionToken: token, },);
  const feedResult = await loadLocationExplorer({ worldId, sessionToken: token, },);

  if (!detailsResult.ok) {
    host.showError(detailsResult.error,);
    return true;
  }

  const namesById = new Map<string, string>();
  if (feedResult.ok) {
    for (const row of feedResult.data.locations) {
      const id = field(row, "id",);
      const label = field(row, "name",);
      if (id && label) { namesById.set(id, label,); }
    }
  }

  const breadcrumb = pathResult.ok ? renderLocationPath(pathResult.data, namesById,) : "";
  system(host, renderLocationDetails(detailsResult.data, breadcrumb || undefined,),);
  return true;
}
