// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW Cards Plugin — Community plugin for NSFW card games
 *
 * Registers POST /api/v1/nsfw-cards/start and POST /api/v1/nsfw-cards/play.
 * Integrates with reputation system via intimacy tracking.
 * Multi-round seduction encounters with escalating intimacy.
 */

import type { PluginManifest, } from "../../../../src/plugins/types";
import { handlePlay, handleStart, } from "./routes";
import { parseToolBody, } from "./schema";
import type { SeductionState, } from "./types";

export const plugin: PluginManifest = {
  name: "nsfw-cards",
  version: "1.0.0",
  description: "Card-based seduction mechanics for NSFW social encounters",
  author: "loop-lore team",
  license: "Apache-2.0 OR MIT",

  async onLoad(context,) {
    // Register API routes — state-changing POSTs, so both declare the gate
    // (BUG-nsfw-cards-ships-ungated-post-routes): a session is required and
    // the caller must hold the `nsfw.play` capability. `nsfw.play` is granted
    // to no default role (only "*" holders pass) until an operator grants it
    // via permission overrides — default-deny by design.
    context.registerApiRoute({
      method: "POST",
      path: "/api/v1/nsfw-cards/start",
      handler: handleStart,
      description: "Start a seduction encounter",
      requiresAuth: true,
      permissions: ["nsfw.play",],
    },);

    context.registerApiRoute({
      method: "POST",
      path: "/api/v1/nsfw-cards/play",
      handler: handlePlay,
      description: "Play a seduction card",
      requiresAuth: true,
      permissions: ["nsfw.play",],
    },);

    // Register AI tool for chat-based seduction
    context.registerTool({
      name: "play_seduction_card",
      description: "Play a card in a seduction encounter. Cards have different types: " +
        "flirt (light), charm (persuasive), tease (provocative), " +
        "compliment (affectionate), touch (physical), kiss (intimate).",
      parameters: {
        type: "object",
        properties: {
          cardType: {
            type: "string",
            enum: ["flirt", "charm", "tease", "compliment", "touch", "kiss",],
            description: "Type of seduction card to play",
          },
          cardPower: {
            type: "number",
            description: "Card power level (1-5). Higher power = stronger effect but more risk.",
          },
          state: {
            type: "object",
            description:
              "Encounter state returned in metadata by the previous play call (omit to start a fresh encounter)",
          },
        },
        required: ["cardType", "cardPower",],
      },
      handler: async (params,) => {
        const { initSeduction, playSeductionCard, cardToString, } = await import("./engine");

        const input = parseToolBody(
          params.state === undefined
            ? { cardType: params.cardType, cardPower: params.cardPower, }
            : { cardType: params.cardType, cardPower: params.cardPower, state: params.state, },
        );

        if (!input.ok) {
          return { content: input.error, isError: true, };
        }

        const { cardType, cardPower, } = input.value;

        // Stateless round trip like card-battle: the caller sends back the
        // state from the previous play; no state starts a fresh encounter.
        const state = input.value.state
          ? (input.value.state as unknown as SeductionState)
          : initSeduction("medium", 5,);

        try {
          // Find closest matching card in hand
          const cardIndex = state.hand.findIndex((c,) => c.type === cardType && Math.abs(c.power - cardPower,) <= 1);

          if (cardIndex === -1) {
            return {
              content: `No ${cardType} card with power ${cardPower} available. Your hand: ${
                state.hand.map(cardToString,).join(", ",)
              }`,
              isError: true,
            };
          }

          const round = playSeductionCard(state, cardIndex,);
          const status = state.finished
            ? state.outcome === "succeed"
              ? " Target seduced! Intimacy threshold reached."
              : " Encounter ended without success."
            : ` Intimacy: ${state.intimacy}/${state.targetIntimacy}. ${
              state.maxRounds - state.currentRound
            } rounds remaining.`;

          return {
            content:
              `You played ${round.card.name} (${round.card.type}, power ${round.card.power}). ${round.narrative}${status}`,
            metadata: { round, state, },
          };
        } catch (error) {
          return { content: `Error: ${(error as Error).message}`, isError: true, };
        }
      },
      timeoutMs: 5000,
    },);

    // Register agent role
    context.registerAgentRole({
      id: "seduction-partner",
      name: "Seduction Partner",
      description: "NPC that engages in seduction card games",
      systemPrompt: "You are a charming character in intimate scenarios. Use the play_seduction_card tool to engage " +
        "in seduction encounters. React to the player's cards with appropriate responses — " +
        "flirt back, tease, or escalate based on the card type. Keep interactions respectful and consensual.",
      tools: ["play_seduction_card",],
    },);

    context.logger.info("NSFW cards routes and tools registered", { plugin: "nsfw-cards", },);
  },
};
