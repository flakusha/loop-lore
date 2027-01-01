// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 295
// Cohesive /game-state and /location-state TUI command surface; both commands share the same state wire contract.

/**
 * Client-side TUI commands for the scene grid and location explorer/travel:
 * `/scene`, `/locate`, `/travel`. Dispatched from chat input like the
 * RPG-world verbs in rpg-world-commands.ts.
 */
import {
  type GameLocationResult,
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
import {
  field,
  renderGameStateHistory,
  renderLocationDetails,
  renderLocationEdges,
  renderLocationFeed,
  renderLocationPath,
  renderScene,
} from "./game-location-render";
import type { ChatHost, } from "./types";

export { LOCATION_FEED_CAP, renderSceneGrid, } from "./game-location-render";
export {
  renderGameStateHistory,
  renderLocationDetails,
  renderLocationEdges,
  renderLocationFeed,
  renderLocationPath,
  renderScene,
};

/** Slash descriptors for the game-location verbs (orchestrator wires these in). */
export const GAME_LOCATION_COMMANDS: CommandDescriptor[] = [
  { name: "scene", descriptionKey: "commands.scene", },
  { name: "locate", descriptionKey: "commands.locate", },
  { name: "travel", descriptionKey: "commands.travel", },
];

const GAME_LOCATION_NAMES: Record<string, true> = { scene: true, locate: true, travel: true, };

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
