// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import {
  createBattleMemory,
  makeNPCDecision,
  type NPCBattleMemory,
  type NPCPersonality,
  wouldNPCSurrender,
} from "../../battle";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { internalError, jsonResponse, } from "../http-utils";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";

/**
 * @param _opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { battle: { npc: { decision: { ...; }; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function npcRoutes(_opts: HandlerOpts, prefix = "/api",) {
  return new Elysia({ name: "battle-npc", },)
    .post(
      `${prefix}/battle/npc/decision`,
      (ctx,) => {
        try {
          const body = ctx.body as {
            personality: NPCPersonality;
            currentHealth: number;
            maxHealth: number;
            enemyCount: number;
            allyCount: number;
            battleMemories: NPCBattleMemory[];
          };

          const decision = makeNPCDecision(
            body.personality,
            body.currentHealth,
            body.maxHealth,
            body.enemyCount,
            body.allyCount,
            body.battleMemories,
          );

          return jsonResponse(decision,);
        } catch (error) {
          return internalError(log(), "Failed to make NPC decision", error,);
        }
      },
      {
        response: { 200: SuccessResponse, 500: ErrorResponse, },
        detail: {
          summary: "NPC combat decision",
          description: "Make NPC combat decision based on personality and situation.",
          tags: ["Battle", "NPC",],
        },
      },
    )
    .post(
      `${prefix}/battle/npc/memory`,
      (ctx,) => {
        try {
          const body = ctx.body as {
            battleId: string;
            outcome: "victory" | "defeat" | "draw";
            opponents: string[];
            opponentLevel: number;
            npcLevel: number;
          };

          const memory = createBattleMemory(
            body.battleId,
            body.outcome,
            body.opponents,
            body.opponentLevel,
            body.npcLevel,
          );

          return jsonResponse(memory,);
        } catch (error) {
          return internalError(log(), "Failed to create battle memory", error,);
        }
      },
      {
        response: { 200: SuccessResponse, 500: ErrorResponse, },
        detail: {
          summary: "Create battle memory",
          description: "Record a battle outcome in NPC memory.",
          tags: ["Battle", "NPC",],
        },
      },
    )
    .post(
      `${prefix}/battle/npc/surrender`,
      (ctx,) => {
        try {
          const body = ctx.body as {
            personality: NPCPersonality;
            currentHealth: number;
            maxHealth: number;
            battleMemories: NPCBattleMemory[];
          };

          const result = wouldNPCSurrender(
            body.personality,
            body.currentHealth,
            body.maxHealth,
            body.battleMemories,
          );

          return jsonResponse(result,);
        } catch (error) {
          return internalError(log(), "Failed to check NPC surrender", error,);
        }
      },
      {
        response: { 200: SuccessResponse, 500: ErrorResponse, },
        detail: {
          summary: "NPC surrender check",
          description: "Check if NPC would surrender based on personality and situation.",
          tags: ["Battle", "NPC",],
        },
      },
    );
}
