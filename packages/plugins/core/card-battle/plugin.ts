// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Card Battle Plugin — Core plugin shipped with loop-lore
 *
 * Registers card-based combat system with action modifiers.
 * Integrates with battle system via damage calculation.
 * Supports both card-combat and NSFW event mechanics.
 *
 * License: Apache-2.0 OR MIT
 */

import type { PluginManifest } from "../../../../src/plugins/types";
import { handleStart, handlePlay, handleActions } from "./routes";
import { parsePlayBody, parseStartBody } from "./schema";
import { initBattle, playBattleCard, cardToString } from "./engine";
import { COMBAT_ACTIONS, DIFFICULTIES } from "./types";
import type { CardBattleState } from "./types";

export const plugin: PluginManifest = {
  name: "card-battle",
  version: "1.0.0",
  description:
    "Card-based combat — play cards with combat actions to deal damage. Integrates with battle and NSFW systems.",
  author: "loop-lore team",
  license: "Apache-2.0 OR MIT",

  async onLoad(context) {
    // Register API routes
    context.registerApiRoute({
      method: "POST",
      path: "/api/v1/card-battle/start",
      handler: handleStart,
      description: "Start a new card battle",
      requiresAuth: true,
    });

    context.registerApiRoute({
      method: "POST",
      path: "/api/v1/card-battle/play",
      handler: handlePlay,
      description: "Play a card in an ongoing battle",
      requiresAuth: true,
    });

    context.registerApiRoute({
      method: "GET",
      path: "/api/v1/card-battle/actions",
      handler: handleActions,
      description: "List available combat actions",
      requiresAuth: true,
    });

    // Register AI tool for chat-based card combat
    context.registerTool({
      name: "play_card_battle",
      description: "Play a card-battle round. Start a battle, then play cards with combat actions to defeat the opponent.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["start", "play"],
            description: '"start" to begin a new battle, "play" to play a card',
          },
          difficulty: {
            type: "string",
            enum: [...DIFFICULTIES],
            description: "Opponent difficulty (for start)",
          },
          cardIndex: {
            type: "number",
            description: "Index of card in hand to play (0-based, for play)",
          },
          combatAction: {
            type: "string",
            enum: [...COMBAT_ACTIONS],
            description: "Combat action to use (for play) — the HTTP body field is `action`",
          },
          state: {
            type: "object",
            description: "Battle state returned by start or the previous play (for play)",
          },
        },
        required: ["action"],
      },
      handler: async (params) => {
        const action = params.action as string;

        if (action === "start") {
          const input = parseStartBody({ difficulty: params.difficulty });
          if (!input.ok) {
            return {
              content: input.error,
              isError: true,
            };
          }
          const state = initBattle(input.value.playerHp, input.value.difficulty, input.value.handSize);
          const handStr = state.playerHand
            .map((c, i) => `[${i}] ${cardToString(c)}`)
            .join(", ");
          return {
            content: `Battle started! HP: ${state.playerHp}/${state.playerMaxHp} vs ${state.opponentHp}/${state.opponentMaxHp}. Your hand: ${handStr}. Actions: ${COMBAT_ACTIONS.join(", ")}.`,
            metadata: { state },
          };
        }

        if (action === "play") {
          const missing = (["cardIndex", "combatAction", "state"] as const).filter((f) => params[f] === undefined);
          if (missing.length > 0) {
            return {
              content: `play requires: cardIndex (0-based hand index), combatAction — the combat action, one of ${COMBAT_ACTIONS.join(", ")} — and state (the state object returned by start or the previous play).`,
              isError: true,
            };
          }
          const input = parsePlayBody({
            cardIndex: params.cardIndex,
            action: params.combatAction,
            state: params.state,
          });
          if (!input.ok) {
            return {
              content: input.error,
              isError: true,
            };
          }

          // Same stateless round trip as the route: the state travels with the caller.
          const battleState = input.value.state as unknown as CardBattleState;
          try {
            const round = playBattleCard(battleState, input.value.cardIndex, input.value.action);
            const handStr = battleState.playerHand
              .map((c, i) => `[${i}] ${cardToString(c)}`)
              .join(", ");
            const status = battleState.finished
              ? `Battle over — winner: ${battleState.winner}.`
              : `Your hand: ${handStr}.`;
            return {
              content: `${round.narrative} HP: ${battleState.playerHp}/${battleState.playerMaxHp} vs ${battleState.opponentHp}/${battleState.opponentMaxHp}. ${status}`,
              metadata: { state: battleState },
            };
          } catch (error) {
            return { content: `Error: ${(error as Error).message}`, isError: true };
          }
        }

        return { content: 'Unknown action. Use "start" or "play".', isError: true };
      },
    });

    // Register agent role for card combat NPCs
    context.registerAgentRole({
      id: "card-battler",
      name: "Card Battler",
      description: "An NPC that engages in card-based combat encounters",
      systemPrompt:
        "You are a card battler in this world. When players challenge you, use the card-battle system. " +
        "Describe your actions dramatically — attacks are fierce, feints are cunning, blocks are heroic. " +
        "Show your cards with flair and react to the player's choices.",
      tools: ["play_card_battle"],
    });

    context.logger.info("Card battle routes, tools, and agent role registered", { plugin: "card-battle", });
  },
};