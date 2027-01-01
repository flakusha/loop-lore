// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plot-autopilot routes — owner-gated proposal + acceptance of story beats
 * from `PlotAutopilot` (FEAT-2026-030).
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { isChatOwner, } from "../../chat/service";
import type { DB, } from "../../db/schema";
import { createPlotAutopilot, type PlotBeat, } from "../../story/plot-autopilot";
import { QuestEngine, } from "../../story/quest-engine";
import { ErrorResponse, } from "../../validation/schemas";
import {
  forbiddenResponse,
  jsonError,
  jsonResponse,
  withUserAuth,
} from "../http-utils";
import { loadChat, notFound, } from "./helpers";

/** Body accepted by POST /story/plot/propose. */
const ProposeBody = t.Object({ count: t.Optional(t.Integer({ minimum: 1, maximum: 10, },),), },);
/** Body accepted by POST /story/plot/accept. */
const AcceptBody = t.Object({
  title: t.String({ minLength: 1, },),
  description: t.String({ minLength: 1, },),
  questId: t.Optional(t.String(),),
  rationale: t.Optional(t.String(),),
},);

const BeatSchema = t.Object({
  id: t.String(),
  title: t.String(),
  description: t.String(),
  questId: t.Optional(t.String(),),
  rationale: t.String(),
},);

const ProposeResponse = t.Object({ beats: t.Array(BeatSchema,), },);
const AcceptResponse = t.Object({ ok: t.Literal(true,), },);
const AuthErrors = { 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, };

/**
 * Plot-autopilot routes for one story chat.
 * @param opts
 * @param opts.database
 * @param prefix
 * @returns Elysia plugin
 */
export function plotBeatRoutes(
  opts: { database: Kysely<DB> },
  prefix = "/api/v1",
) {
  const db = opts.database;
  return new Elysia({ name: "story-plot-beats", },)
    .post(
      `${prefix}/chats/:id/story/plot/propose`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, body, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }
          if (!chat.world_id) {
            return jsonError({ message: "Chat has no world — plot autopilot requires a world context", status: 400, },);
          }

          const autopilot = createPlotAutopilot({
            db,
            questEngine: new QuestEngine(db,),
            worldId: chat.world_id,
            chatId: params.id,
          },);

          const beats = await autopilot.proposeBeats(body.count,);
          return jsonResponse({ beats, },);
        },),
      {
        body: ProposeBody,
        response: { 200: ProposeResponse, 400: ErrorResponse, ...AuthErrors, 422: ErrorResponse, },
      },
    )
    .post(
      `${prefix}/chats/:id/story/plot/accept`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, body, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }
          if (!chat.world_id) {
            return jsonError({ message: "Chat has no world — plot autopilot requires a world context", status: 400, },);
          }

          const beat: PlotBeat = {
            id: crypto.randomUUID(),
            title: body.title,
            description: body.description,
            rationale: body.rationale ?? "",
            ...(body.questId === undefined ? {} : { questId: body.questId, }),
          };

          const autopilot = createPlotAutopilot({
            db,
            questEngine: new QuestEngine(db,),
            worldId: chat.world_id,
            chatId: params.id,
          },);

          await autopilot.acceptBeat(beat,);
          return jsonResponse({ ok: true as const, },);
        },),
      {
        body: AcceptBody,
        response: { 200: AcceptResponse, 400: ErrorResponse, 500: ErrorResponse, ...AuthErrors, 422: ErrorResponse, },
      },
    );
}
