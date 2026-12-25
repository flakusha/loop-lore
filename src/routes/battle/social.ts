// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import {
  calculateDemoralizeEffect,
  calculateInspireEffect,
  calculateIntimidationEffect,
  calculateRallyEffect,
  calculateSurrenderChance,
  calculateTauntEffect,
  type MoraleState,
} from "../../battle";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { internalError, jsonResponse, } from "../http-utils";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";

/**
 * @param _opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { battle: { social: { ...; }; }; }; } & ... 4 more ... & { ...; }, { ...; }, { ...; }>}
 */
export function socialRoutes(_opts: HandlerOpts, prefix = "/api",) {
  return new Elysia({ name: "battle-social", },)
    .post(
      `${prefix}/battle/social/intimidate`,
      (ctx,) => {
        try {
          const body = ctx.body as {
            attackerLevel: number;
            attackerIntimidation: number;
            targetLevel: number;
            targetMorale: MoraleState;
          };

          const result = calculateIntimidationEffect(
            body.attackerLevel,
            body.attackerIntimidation,
            body.targetLevel,
            body.targetMorale,
          );

          return jsonResponse(result,);
        } catch (error) {
          return internalError(log(), "Failed to calculate intimidation", error,);
        }
      },
      {
        response: { 200: SuccessResponse, 500: ErrorResponse, },
        detail: {
          summary: "Intimidation check",
          description: "Calculate intimidation effect on target morale.",
          tags: ["Battle", "Social",],
        },
      },
    )
    .post(
      `${prefix}/battle/social/taunt`,
      (ctx,) => {
        try {
          const body = ctx.body as {
            attackerCharisma: number;
            targetMorale: MoraleState;
            targetPersonality: "aggressive" | "cautious" | "neutral";
          };

          const result = calculateTauntEffect(
            body.attackerCharisma,
            body.targetMorale,
            body.targetPersonality,
          );

          return jsonResponse(result,);
        } catch (error) {
          return internalError(log(), "Failed to calculate taunt", error,);
        }
      },
      {
        response: { 200: SuccessResponse, 500: ErrorResponse, },
        detail: {
          summary: "Taunt check",
          description: "Calculate taunt effect based on charisma and target personality.",
          tags: ["Battle", "Social",],
        },
      },
    )
    .post(
      `${prefix}/battle/social/surrender`,
      (ctx,) => {
        try {
          const body = ctx.body as {
            targetMorale: MoraleState;
            attackerReputation: number;
            targetHealthPercent: number;
          };

          const result = calculateSurrenderChance(
            body.targetMorale,
            body.attackerReputation,
            body.targetHealthPercent,
          );

          return jsonResponse(result,);
        } catch (error) {
          return internalError(log(), "Failed to calculate surrender", error,);
        }
      },
      {
        response: { 200: SuccessResponse, 500: ErrorResponse, },
        detail: {
          summary: "Surrender check",
          description: "Calculate chance of target surrendering.",
          tags: ["Battle", "Social",],
        },
      },
    )
    .post(
      `${prefix}/battle/social/rally`,
      (ctx,) => {
        try {
          const body = ctx.body as {
            leaderCharisma: number;
            leaderLevel: number;
            allyMorale: MoraleState;
          };

          const result = calculateRallyEffect(
            body.leaderCharisma,
            body.leaderLevel,
            body.allyMorale,
          );

          return jsonResponse(result,);
        } catch (error) {
          return internalError(log(), "Failed to calculate rally", error,);
        }
      },
      {
        response: { 200: SuccessResponse, 500: ErrorResponse, },
        detail: {
          summary: "Rally allies",
          description: "Calculate morale boost from rallying allies.",
          tags: ["Battle", "Social",],
        },
      },
    )
    .post(
      `${prefix}/battle/social/inspire`,
      (ctx,) => {
        try {
          const body = ctx.body as {
            leaderCharisma: number;
            leaderInspiration: number;
            allyMorale: MoraleState;
          };

          const result = calculateInspireEffect(
            body.leaderCharisma,
            body.leaderInspiration,
            body.allyMorale,
          );

          return jsonResponse(result,);
        } catch (error) {
          return internalError(log(), "Failed to calculate inspire", error,);
        }
      },
      {
        response: { 200: SuccessResponse, 500: ErrorResponse, },
        detail: {
          summary: "Inspire allies",
          description: "Calculate morale boost from inspiring allies.",
          tags: ["Battle", "Social",],
        },
      },
    )
    .post(
      `${prefix}/battle/social/demoralize`,
      (ctx,) => {
        try {
          const body = ctx.body as {
            attackerIntimidation: number;
            attackerLevel: number;
            targetMorale: MoraleState;
          };

          const result = calculateDemoralizeEffect(
            body.attackerIntimidation,
            body.attackerLevel,
            body.targetMorale,
          );

          return jsonResponse(result,);
        } catch (error) {
          return internalError(log(), "Failed to calculate demoralize", error,);
        }
      },
      {
        response: { 200: SuccessResponse, 500: ErrorResponse, },
        detail: {
          summary: "Demoralize enemies",
          description: "Calculate morale reduction from demoralizing enemies.",
          tags: ["Battle", "Social",],
        },
      },
    );
}
