// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 283
// Cohesive TUI RPG/world slash-command surface; command parsing and rendering stay together.

/**
 * Client-side TUI commands for the RPG-world surfaces: crafting
 * (`/recipes`, `/craft`, `/stations`), trade (`/trade-balance`,
 * `/trade-history`, `/offers`) and GM notes (`/gm-notes`). Dispatch mirrors
 * content-commands: read-first, destructive delete needs a trailing
 * `confirm`. Story verbs are excluded (another lane owns story). World/actor
 * resolve from the active chat via rpg-world-api helpers.
 * The orchestrator registers `RPG_WORLD_COMMANDS` + `dispatchRpgWorldCommand`.
 */
import {
  acceptTradeOffer,
  cancelTradeOffer,
  craftAttempt,
  getChatWorldId,
  getTradeBalance,
  getTradeHistory,
  listCraftingRecipes,
  listCraftingStations,
  listTradeOffers,
  resolveChatActorId,
} from "../rpg-world-api";
import type { CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

import { field, numberedRows, report, } from "./rpg-world-commands-format";
import { dispatchGmNotesCommand, } from "./rpg-world-gm-notes";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 283
// Cohesive TUI RPG/world slash-command surface; command parsing and rendering stay together.
/**
 * Client-side TUI commands for the RPG-world surfaces: crafting
 * `/trade-history`, `/offers`) and GM notes (`/gm-notes`). Dispatch mirrors
 * content-commands: read-first, destructive delete needs a trailing
 * `confirm`. Story verbs are excluded (another lane owns story). World/actor
 * resolve from the active chat via rpg-world-api helpers.
 * The orchestrator registers `RPG_WORLD_COMMANDS` + `dispatchRpgWorldCommand`.
 */

/** Slash descriptors for the RPG-world verbs (orchestrator wires these in). */
export const RPG_WORLD_COMMANDS: CommandDescriptor[] = [
  { name: "recipes", descriptionKey: "commands.recipes", },
  { name: "craft", descriptionKey: "commands.craft", },
  { name: "stations", descriptionKey: "commands.stations", },
  { name: "trade-balance", descriptionKey: "commands.tradeBalance", },
  { name: "trade-history", descriptionKey: "commands.tradeHistory", },
  { name: "offers", descriptionKey: "commands.offers", },
  { name: "gm-notes", descriptionKey: "commands.gmNotes", },
];

const RPG_WORLD_NAMES: Record<string, true> = {
  recipes: true,
  craft: true,
  stations: true,
  "trade-balance": true,
  "trade-history": true,
  offers: true,
  "gm-notes": true,
};

/**
 * Resolve the active chat's world id.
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
 * Handle the RPG-world slash verbs.
 * @param host - chat widget host (chat id, token, transcript sinks)
 * @param text - trimmed input starting with `/`
 * @returns true when the text was one of these commands
 */
export async function dispatchRpgWorldCommand(host: ChatHost, text: string,): Promise<boolean> {
  const parts = text.trim().split(/\s+/,).filter(Boolean,);
  const name = parts[0]?.slice(1,) ?? "";
  if (RPG_WORLD_NAMES[name] !== true) { return false; }
  if (!host.chatId) {
    host.showError("No active chat. Create or select a chat first.",);
    return true;
  }

  const token = host.sessionToken;
  const chatId = host.chatId;
  const rest = parts.slice(1,);

  if (await dispatchGmNotesCommand(host, parts, name,)) { return true; }

  const worldId = await worldIdFor(host,);
  if (!worldId) { return true; }

  if (name === "recipes") {
    const result = await listCraftingRecipes({ worldId, sessionToken: token, },);
    report(
      host,
      result,
      (rows,) =>
        numberedRows(
          rows,
          "No recipes.",
          (r,) => `${field(r, "id",)} ${field(r, "name",)} (${field(r, "discipline",)} t${field(r, "tier",)})`,
        ),
    );

    return true;
  }

  if (name === "stations") {
    const result = await listCraftingStations({ worldId, sessionToken: token, },);
    report(
      host,
      result,
      (rows,) =>
        numberedRows(
          rows,
          "No stations.",
          (r,) => `${field(r, "id",)} ${field(r, "name",)} (${field(r, "stationType", "station_type",)})`,
        ),
    );

    return true;
  }

  if (name === "craft") {
    const recipeId = rest[0];
    if (!recipeId) {
      host.showError("Usage: /craft <recipeId> [stationInstanceId]",);
      return true;
    }

    const actor = await resolveChatActorId({ chatId, sessionToken: token, },);
    if (!actor.ok) {
      host.showError(actor.error,);
      return true;
    }

    if (!actor.data) {
      host.showError("No actor for this chat. Join the chat with a character first.",);
      return true;
    }

    const result = await craftAttempt({
      worldId,
      actorId: actor.data,
      recipeId,
      stationInstanceId: rest[1],
      sessionToken: token,
    },);

    report(
      host,
      result,
      (data,) =>
        `Craft ${field(data, "status",)} (quality ${field(data, "quality",)}): ${field(data, "outputItemId",)} x${
          field(data, "outputQuantity",)
        }`,
    );

    return true;
  }

  if (name === "trade-balance") {
    const actorId = rest[0];
    if (!actorId) {
      host.showError("Usage: /trade-balance <actorId> [currency]",);
      return true;
    }

    const result = await getTradeBalance({ worldId, actorId, currency: rest[1], sessionToken: token, },);
    report(host, result, (data,) => `Balance for ${actorId}: ${field(data, "balance",)}`,);
    return true;
  }

  if (name === "trade-history") {
    const actorId = rest[0];
    if (!actorId) {
      host.showError("Usage: /trade-history <actorId>",);
      return true;
    }

    const result = await getTradeHistory({ worldId, actorId, sessionToken: token, },);
    report(
      host,
      result,
      (rows,) =>
        numberedRows(
          rows,
          "No trade history.",
          (r,) =>
            `${field(r, "id",)} ${field(r, "buyerActorId",)} -> ${field(r, "sellerActorId",)} ${field(r, "price",)} ${
              field(r, "currencyType",)
            }`,
        ),
    );

    return true;
  }

  // offers
  const actorId = rest[0];
  if (!actorId) {
    host.showError("Usage: /offers <actorId> [accept|cancel <offerId>]",);
    return true;
  }

  const verb = rest[1];
  if (verb === "accept" || verb === "cancel") {
    const offerId = rest[2];
    if (!offerId) {
      host.showError(`Usage: /offers <actorId> ${verb} <offerId>`,);
      return true;
    }

    const result = verb === "accept"
      ? await acceptTradeOffer({ worldId, offerId, actorId, sessionToken: token, },)
      : await cancelTradeOffer({ worldId, offerId, actorId, sessionToken: token, },);

    report(host, result, () => `Offer ${offerId} ${verb === "accept" ? "accepted" : "cancelled"}.`,);
    return true;
  }

  const result = await listTradeOffers({ worldId, actorId, sessionToken: token, },);
  report(
    host,
    result,
    (rows,) =>
      numberedRows(
        rows,
        "No offers.",
        (r,) => `${field(r, "id",)} ${field(r, "status",)} price ${field(r, "price",)}`,
      ),
  );

  return true;
}
