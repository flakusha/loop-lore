// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * XP & Loot Routes.
 *
 * XP: pure level/calculation endpoints plus the LevelService award pipeline.
 * Loot: generation, persistence, and loot-table management.
 *
 *   XP:
 *     POST /api/rpg/xp/award   — award XP through the pipeline + persist
 *     GET  /api/rpg/xp/history — XP ledger history for an actor
 *     POST /api/rpg/xp/level   — compute level from XP
 *     POST /api/rpg/xp/next    — XP needed to reach next level
 *
 *   Loot:
 *     POST /api/rpg/loot/generate — generate loot from entries
 *     POST /api/rpg/loot/persist  — persist generated loot to world_items
 *     POST /api/rpg/loot/tables   — create a loot table
 *     POST /api/rpg/loot/tables/:id/entries — add an entry
 *     POST /api/rpg/loot/tables/:id/roll   — roll a loot table
 */
import { Elysia, t, } from "elysia";
import { awardXpToActor, } from "../../rpg/level";
import { LevelServiceError, } from "../../rpg/level/types.js";
import { generateLoot, type LootEntry, type LootResult, persistLoot, } from "../../rpg/loot";
import { checkMechanicEnabled, RpgMechanic, } from "../../rpg/service/world-gate";
import { getXpHistory, } from "../../rpg/service/xp";
import { levelFromXp, xpToNextLevel, } from "../../rpg/xp";
import { ErrorResponse, } from "../../validation/schemas";
import { internalError, jsonError, jsonResponse, withUserAuth, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireNsfwActorAccess, } from "../nsfw/shared";
import { requireWorldOwner, } from "../worlds/access";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";
import { AwardBody, GenerateBody, LevelBody, NextBody, PersistBody, } from "./xp-loot-schemas";

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function xpLootRoutes({ database, }: HandlerOpts, prefix = "/api",): Elysia {
  const deps = { database: database, };
  const R = `${prefix}/rpg`;

  return (
    new Elysia({ name: "rpg-xp-loot", },)
      // ── XP: award ──────────────────────────────────────────
      .post(`${R}/xp/award`, (ctx,) =>
        withUserAuth(ctx, async (_userId,) => {
          const body = ctx.body as {
            actorId: string;
            amount: number;
            source: string;
            description?: string;
            referenceId?: string;
            chatId?: string;
            worldId?: string;
            currentLevel?: number;
            currentXp?: number;
          };

          const actorId = await requireNsfwActorAccess(
            database,
            body.actorId,
            requestAuth(ctx,),
          );

          if (typeof actorId !== "string") { return actorId; }

          // Per-world rpg_xp opt-in (FEAT-gate-xp): an explicit worldId that is
          // opted out rejects with 403. No worldId stays fail-open (world-less
          // callers have no gate to consult).
          if (body.worldId) {
            const gate = await checkMechanicEnabled(database, body.worldId, RpgMechanic.Xp,);
            if (!gate.allowed) {
              return jsonError(gate.reason ?? "RPG XP not enabled for this world", 403,);
            }
          }

          try {
            const result = await awardXpToActor(database, {
              actorId: body.actorId,
              amount: body.amount,
              source: body.source,
              description: body.description,
              referenceId: body.referenceId,
              chatId: body.chatId,
            },);

            return jsonResponse(result,);
          } catch (error) {
            if (error instanceof LevelServiceError) {
              return jsonError(error.message, 400,);
            }

            return internalError(log(), "Failed to award XP", error,);
          }
        },), {
        body: AwardBody,
        response: {
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Award XP",
          description: "Award XP through the LevelService pipeline (level-up, HP, growth, ASI staging).",
          tags: ["RPG", "XP",],
        },
      },)
      // ── XP: history ────────────────────────────────────────
      .get(`${R}/xp/history`, (ctx,) =>
        withUserAuth(ctx, async (_userId,) => {
          try {
            const { actorId, limit, } = ctx.query as { actorId?: string; limit?: string };
            if (!actorId) { return jsonError("actorId query param required", 400,); }
            const actorErr = await requireNsfwActorAccess(
              database,
              actorId,
              requestAuth(ctx,),
            );

            if (typeof actorErr !== "string") { return actorErr; }
            const rows = await getXpHistory(deps, actorId, limit ? Number(limit,) : 50,);
            return jsonResponse({ entries: rows, },);
          } catch (error) {
            log().error("Failed to fetch XP history", error instanceof Error ? error : undefined,);
            return jsonError("Internal server error", 500,);
          }
        },), {
        query: t.Object({
          actorId: t.String(),
          limit: t.Optional(t.String(),),
        },),
        response: {
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Get XP history",
          description: "Fetch XP ledger entries for an actor.",
          tags: ["RPG", "XP",],
        },
      },)
      // ── XP: level ──────────────────────────────────────────
      .post(`${R}/xp/level`, (ctx,) =>
        withUserAuth(ctx, async (_userId,) => {
          try {
            const body = ctx.body as { xp: number };
            return jsonResponse({ level: levelFromXp(body.xp,), },);
          } catch (error) {
            log().error("Failed to compute level", error instanceof Error ? error : undefined,);
            return jsonError("Internal server error", 500,);
          }
        },), {
        body: LevelBody,
        response: { 401: ErrorResponse, 422: ErrorResponse, },
        detail: {
          summary: "Compute level from XP",
          description: "Return the highest level achievable with the given total XP.",
          tags: ["RPG", "XP",],
        },
      },)
      // ── XP: next level ─────────────────────────────────────
      .post(`${R}/xp/next`, (ctx,) =>
        withUserAuth(ctx, async (_userId,) => {
          try {
            const body = ctx.body as { currentLevel: number; currentXp: number };
            const needed = xpToNextLevel(body.currentLevel, body.currentXp,);
            return jsonResponse({ xpToNextLevel: needed, },);
          } catch (error) {
            log().error("Failed to compute next level", error instanceof Error ? error : undefined,);
            return jsonError("Internal server error", 500,);
          }
        },), {
        body: NextBody,
        response: { 401: ErrorResponse, 422: ErrorResponse, },
        detail: {
          summary: "XP to next level",
          description: "Return XP needed to advance from the current level.",
          tags: ["RPG", "XP",],
        },
      },)
      // ── Loot: generate ─────────────────────────────────────
      .post(`${R}/loot/generate`, (ctx,) =>
        withUserAuth(ctx, async (_userId,) => {
          try {
            const body = ctx.body as {
              entries: LootEntry[];
              level: number;
              dropCount?: number;
              luckModifier?: number;
            };

            const result = generateLoot(body.entries, body.level, body.dropCount ?? 1, body.luckModifier ?? 0,);
            return jsonResponse(result,);
          } catch (error) {
            log().error("Failed to generate loot", error instanceof Error ? error : undefined,);
            return jsonError("Internal server error", 500,);
          }
        },), {
        body: GenerateBody,
        response: { 401: ErrorResponse, 422: ErrorResponse, },
        detail: {
          summary: "Generate loot",
          description: "Generate loot from a set of loot-table entries.",
          tags: ["RPG", "Loot",],
        },
      },)
      // ── Loot: persist ──────────────────────────────────────
      .post(`${R}/loot/persist`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          try {
            const body = ctx.body as {
              result: LootResult;
              worldId: string;
              actorId?: string;
              locationId?: string;
              defaultCategory?: string;
              ledgerKey?: string;
            };

            // Trust boundary: persistLoot performs no authorization, so the
            // destination world must be mutable by the caller (owner/admin)
            // for every drop, including location drops without an actorId.
            const auth = requestAuth(ctx,);
            const worldErr = await requireWorldOwner(
              database,
              body.worldId,
              userId,
              auth.userRole,
            );

            if (worldErr) { return worldErr; }
            const gate = await checkMechanicEnabled(database, body.worldId, RpgMechanic.Loot,);
            if (!gate.allowed) {
              return jsonError(gate.reason ?? "RPG loot is not enabled for this world", 403,);
            }

            // The drop may also only target the caller's own actor (or be
            // placed by admin/solo).
            if (body.actorId) {
              const actorErr = await requireNsfwActorAccess(
                database,
                body.actorId,
                auth,
              );

              if (typeof actorErr !== "string") { return actorErr; }
            }

            const persisted = await persistLoot(database, body.result, {
              worldId: body.worldId,
              actorId: body.actorId,
              locationId: body.locationId,
              defaultCategory: body.defaultCategory as any,
              ledgerKey: body.ledgerKey,
            },);

            return jsonResponse(persisted,);
          } catch (error) {
            log().error("Failed to persist loot", error instanceof Error ? error : undefined,);
            return jsonError("Internal server error", 500,);
          }
        },), {
        body: PersistBody,
        response: {
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Persist loot",
          description: "Turn generated loot into world_items instances.",
          tags: ["RPG", "Loot",],
        },
      },)
  );
}
