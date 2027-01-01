// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Legacy preference analytics routes kept separate from run comparison storage. */
import { Elysia, t, } from "elysia";
import { sql, } from "kysely";
import { uid, } from "../utils";
import { ErrorResponse, } from "../validation/schemas";
import { jsonError, jsonResponse, requireUserId, } from "./http-utils";
import { type HandlerOpts as HandleOpts, requestAuth, } from "./http-utils/handler-context";

interface ComparisonBody {
  messageId: unknown;
  referenceModel: unknown;
  preference: unknown;
  confidence: unknown;
}

const VALID_PREFERENCES = ["better", "worse", "same",] as const;

/**
 * @param root0 @param prefix
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function modelComparisonsAnalyticsRoutes(
  { database, }: HandleOpts,
  prefix = "/api",
): Elysia {
  return new Elysia({ name: "model-comparisons-analytics", },)
    .post(`${prefix}/analytics/comparisons`, async (ctx: Record<string, unknown>,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const body = ctx.body as ComparisonBody;
      const { messageId, referenceModel, preference, confidence, } = body;
      if (typeof messageId !== "string" || !messageId) {
        return jsonError({
          message: requestAuth(ctx,).t?.("modelComparisons.messageIdRequired",) ?? "messageId is required (string)",
          status: 400,
        },);
      }

      if (typeof referenceModel !== "string" || !referenceModel) {
        return jsonError({
          message: requestAuth(ctx,).t?.("modelComparisons.referenceModelRequired",) ??
            "referenceModel is required (string)",
          status: 400,
        },);
      }

      if (!VALID_PREFERENCES.includes(preference as (typeof VALID_PREFERENCES)[number],)) {
        return jsonError({
          message: requestAuth(ctx,).t?.("modelComparisons.invalidPreference",) ??
            "preference must be one of: better, worse, same",
          status: 400,
        },);
      }

      if (typeof confidence !== "number" || confidence < 0 || confidence > 1) {
        return jsonError({ message: "confidence must be a number between 0 and 1", status: 400, },);
      }

      const owned = await database
        .selectFrom("messages",)
        .innerJoin("chats", "chats.id", "messages.chat_id",)
        .select("messages.id",)
        .where("messages.id", "=", messageId,)
        .where("chats.created_by", "=", userId,)
        .executeTakeFirst();

      if (!owned) {
        return jsonError({ message: "messageId does not belong to the authenticated user", status: 400, },);
      }

      const id = uid();
      const now = new Date().toISOString();
      await database.insertInto("model_comparisons",).values({
        id,
        message_id: messageId,
        user_id: userId,
        reference_model: referenceModel,
        preference: preference as string,
        confidence,
        created_at: now,
      },).executeTakeFirst();

      return jsonResponse({
        id,
        message_id: messageId,
        user_id: userId,
        reference_model: referenceModel,
        preference,
        confidence,
        created_at: now,
      }, 201,);
    }, {
      response: {
        201: t.Object({
          id: t.String(),
          message_id: t.String(),
          user_id: t.String(),
          reference_model: t.String(),
          preference: t.String(),
          confidence: t.Number(),
          created_at: t.String(),
        },),
        400: ErrorResponse,
        401: ErrorResponse,
      },
      detail: {
        summary: "Submit a model comparison",
        description:
          "Record a user's preference between two models for a given message, with optional confidence score.",
        tags: ["Analytics", "Comparisons",],
      },
    },)
    .get(`${prefix}/analytics/comparisons/leaderboard`, async (ctx: Record<string, unknown>,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const rows = await database
        .selectFrom("model_comparisons",)
        .where("user_id", "=", userId,)
        .select([
          "reference_model",
          sql<number>`count(*)`.as("totalComparisons",),
          sql<number>`sum(CASE WHEN preference = 'better' THEN 1 ELSE 0 END)`.as("betterCount",),
          sql<number>`sum(CASE WHEN preference = 'worse' THEN 1 ELSE 0 END)`.as("worseCount",),
          sql<number>`sum(CASE WHEN preference = 'same' THEN 1 ELSE 0 END)`.as("sameCount",),
          sql<number>`avg(confidence)`.as("avgConfidence",),
        ],)
        .groupBy("reference_model",)
        .orderBy(sql<number>`count(*)`, "desc",)
        .execute();

      const leaderboard = Array.from(rows, (row,) => ({
        reference_model: row.reference_model,
        totalComparisons: row.totalComparisons,
        betterCount: row.betterCount,
        worseCount: row.worseCount,
        sameCount: row.sameCount,
        avgConfidence: row.avgConfidence == null ? null : Math.round(row.avgConfidence * 100,) / 100,
      }),);

      return jsonResponse({ leaderboard, },);
    }, {
      response: { 200: t.Object({ leaderboard: t.Array(t.Any(),), },), 401: ErrorResponse, },
      detail: {
        summary: "Get model comparison leaderboard",
        description:
          "Aggregate comparison statistics grouped by reference model, including preference counts and average confidence.",
        tags: ["Analytics", "Comparisons",],
      },
    },)
    .get(`${prefix}/analytics/comparisons`, async (ctx: Record<string, unknown>,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const query = ctx.query as Record<string, string> | undefined;
      const rawLimit = Number(query?.limit,);
      const limit = Number.isFinite(rawLimit,) ? Math.min(Math.max(Math.floor(rawLimit,), 1,), 200,) : 50;
      const rows = await database.selectFrom("model_comparisons",).selectAll().where("user_id", "=", userId,).orderBy(
        "created_at",
        "desc",
      ).limit(limit,).execute();

      return jsonResponse({ comparisons: rows, },);
    }, {
      response: { 200: t.Object({ comparisons: t.Array(t.Any(),), },), 401: ErrorResponse, },
      detail: {
        summary: "List recent comparisons",
        description: "Retrieve recent model comparisons for the authenticated user, ordered by creation date.",
        tags: ["Analytics", "Comparisons",],
      },
    },);
}
