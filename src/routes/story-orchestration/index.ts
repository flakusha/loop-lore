// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 307

/**
 * Story Orchestration Routes — mounted ONLY from the v1 barrel
 * (`src/routes/v1/standalone-surface.ts`), which passes `/api/v1`.
 *
 * Wires the story-engine surface into the HTTP API per
 * docs/frontend/chat/multi-llm-story.md § API Endpoints:
 *
 *   GET  /api/v1/chats/:id/story/state      — turn state snapshot
 *   POST /api/v1/chats/:id/story/pause      — pause generation
 *   POST /api/v1/chats/:id/story/resume     — resume generation
 *   POST /api/v1/chats/:id/story/step       — execute a single GM turn
 *   POST /api/v1/chats/:id/story/configure  — strategy/maxTurns/thresholds
 *   POST /api/v1/chats/:id/story/narration  — inject a narration beat
 *   POST /api/v1/chats/:id/gm/escalate      — escalate the latest open turn
 *   POST /api/v1/chats/:id/story/escalation/resolve — retry/discard/accept an escalated turn
 */
import { Elysia, t, } from "elysia";
import { isChatOwner, } from "../../chat/service";
import { TurnStrategy, } from "../../db/enums";
import { TurnStatus, turnStatusMachine, } from "../../db/enums-story/turns";
import { isGenerationHeld, } from "../../generation/global-hold";
import { safeJsonStringify, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import { forbiddenResponse, HttpStatus, jsonError, jsonResponse, withUserAuth, } from "../http-utils";
import type { ConfigHandlerOpts, } from "../http-utils/handler-context";
import { createGm, latestOpenTurn, loadChat, notFound, parseGmConfig, } from "./helpers";
import { plotBeatRoutes, } from "./plot-beats";

/** Body accepted by POST /story/step. */
const StepBody = t.Object({ forceActorId: t.Optional(t.String(),), },);
/** Body accepted by POST /story/narration. */
const NarrationBody = t.Object({ text: t.String({ minLength: 1, },), },);
/** Body accepted by POST /story/configure. */
const ConfigureBody = t.Object({
  turnStrategy: t.Optional(t.Enum(TurnStrategy,),),
  maxTurns: t.Optional(t.Integer({ minimum: 1, },),),
  qualityThresholds: t.Optional(t.Record(t.String(), t.Number(),),),
},);

const StateResponse = t.Object({
  chatId: t.String(),
  currentTurn: t.Integer(),
  isPaused: t.Boolean(),
  isComplete: t.Boolean(),
},);

const PausedResponse = t.Object({ ok: t.Literal(true,), isPaused: t.Boolean(), },);
const StepResponse = t.Object({
  turnId: t.String(),
  actorId: t.Union([t.String(), t.Null(),],),
  decision: t.Union([t.Record(t.String(), t.Any(),), t.Null(),],),
  response: t.Union([t.String(), t.Null(),],),
},);

const OkResponse = t.Object({ ok: t.Literal(true,), },);
const EscalateResponse = t.Object({
  ok: t.Literal(true,),
  turnId: t.String(),
  status: t.Literal(TurnStatus.Escalated,),
},);

/** Action accepted by POST /story/escalation/resolve. */
const ResolveEscalationAction = t.Union([
  t.Literal("accept",),
  t.Literal("discard",),
],);

/** Body accepted by POST /story/escalation/resolve. */
const ResolveEscalationBody = t.Object({
  turnId: t.String({ minLength: 1, },),
  action: ResolveEscalationAction,
},);

const ResolveEscalationResponse = t.Object({
  ok: t.Literal(true,),
  turnId: t.String(),
  status: t.Union([
    t.Literal(TurnStatus.Accepted,),
    t.Literal(TurnStatus.Failed,),
  ],),
},);
const AuthErrors = { 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, };

/**
 * @param opts
 * @param opts.database
 * @param opts.config
 * @param prefix
 * @returns the story-orchestration Elysia plugin
 */
export function storyOrchestrationRoutes(
  opts: ConfigHandlerOpts,
  prefix = "/api/v1",
): Elysia {
  const db = opts.database;

  return new Elysia({ name: "story-orchestration", },)
    .use(plotBeatRoutes({ database: db, }, prefix,),)
    .get(
      `${prefix}/chats/:id/story/state`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }
          const gm = createGm(db, opts.config, params.id, chat.gm_config, userId,);
          await gm.initialize();
          return jsonResponse({
            chatId: params.id,
            currentTurn: gm.currentTurn,
            isPaused: gm.isPaused,
            isComplete: gm.isComplete,
          },);
        },),
      {
        response: { 200: StateResponse, ...AuthErrors, },
      },
    )
    .post(
      `${prefix}/chats/:id/story/pause`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }
          const gm = createGm(db, opts.config, params.id, chat.gm_config, userId,);
          await gm.initialize();
          await gm.pause();
          return jsonResponse({ ok: true, isPaused: true, },);
        },),
      {
        response: { 200: PausedResponse, ...AuthErrors, },
      },
    )
    .post(
      `${prefix}/chats/:id/story/resume`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }
          const gm = createGm(db, opts.config, params.id, chat.gm_config, userId,);
          await gm.initialize();
          await gm.resume();
          return jsonResponse({ ok: true, isPaused: false, },);
        },),
      {
        response: { 200: PausedResponse, ...AuthErrors, },
      },
    )
    .post(
      `${prefix}/chats/:id/story/step`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, body, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }

          if (await isGenerationHeld(db,)) {
            return jsonError({ message: "Generation is paused by the operator - try again later", status: 409, },);
          }

          if (body.forceActorId) {
            const participant = await db.selectFrom("chat_participants",)
              .select("actor_id",)
              .where("chat_id", "=", params.id,)
              .where("actor_id", "=", body.forceActorId,)
              .executeTakeFirst();

            if (!participant) {
              return forbiddenResponse("Actor is not a participant in this chat",);
            }
          }

          const gm = createGm(db, opts.config, params.id, chat.gm_config, userId,);
          await gm.initialize();
          const result = await gm.executeTurn(body.forceActorId,);
          return jsonResponse({
            turnId: result.turnId,
            actorId: result.actorId ?? null,
            decision: result.gmDecision,
            response: result.response ?? null,
          },);
        },),
      {
        body: StepBody,
        response: { 200: StepResponse, ...AuthErrors, 409: ErrorResponse, 422: ErrorResponse, },
      },
    )
    .post(
      `${prefix}/chats/:id/story/configure`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, body, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }
          const merged = parseGmConfig(chat.gm_config,);
          if (body.qualityThresholds) {
            merged.qualityThresholds = { ...merged.qualityThresholds, ...body.qualityThresholds, };
          }

          const serialized = safeJsonStringify(merged,);
          if (!serialized.ok) {
            return jsonError({ message: "gm_config serialization failed", status: HttpStatus.InternalServerError, },);
          }

          await db
            .updateTable("chats",)
            .set({
              turn_strategy: body.turnStrategy ?? null,
              max_turns: body.maxTurns ?? null,
              gm_config: serialized.value,
              updated_at: new Date().toISOString(),
            },)
            .where("id", "=", params.id,)
            .execute();

          return jsonResponse({ ok: true, },);
        },),
      {
        body: ConfigureBody,
        response: { 200: OkResponse, ...AuthErrors, 422: ErrorResponse, 500: ErrorResponse, },
      },
    )
    .post(
      `${prefix}/chats/:id/story/narration`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, body, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }
          if (!chat.world_id) {
            return jsonError({
              message: "Chat has no world — narration requires a world context",
              status: HttpStatus.BadRequest,
            },);
          }

          const gm = createGm(db, opts.config, params.id, chat.gm_config, userId,);
          await gm.initialize();
          await gm.injectNarration(chat.world_id, body.text,);
          return jsonResponse({ ok: true, },);
        },),
      {
        body: NarrationBody,
        response: { 200: OkResponse, 400: ErrorResponse, ...AuthErrors, 422: ErrorResponse, },
      },
    )
    .post(
      `${prefix}/chats/:id/gm/escalate`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }
          const turn = await latestOpenTurn(db, params.id,);
          if (!turn) {
            return jsonError({ message: "No open story turn to escalate", status: HttpStatus.NotFound, },);
          }

          await db
            .updateTable("story_turns",)
            .set({ status: TurnStatus.Escalated, updated_at: new Date().toISOString(), },)
            .where("id", "=", turn.id,)
            .execute();

          return jsonResponse({ ok: true, turnId: turn.id, status: TurnStatus.Escalated, },);
        },),
      {
        response: { 200: EscalateResponse, ...AuthErrors, },
      },
    )
    .post(
      `${prefix}/chats/:id/story/escalation/resolve`,
      (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { params, body, } = ctx;
          const chat = await loadChat(db, params.id,);
          if (!chat) { return notFound(); }
          if (!(await isChatOwner(db, params.id, userId,))) { return forbiddenResponse("Not allowed",); }

          const turn = await db
            .selectFrom("story_turns",)
            .select(["id", "status",],)
            .where("id", "=", body.turnId,)
            .where("chat_id", "=", params.id,)
            .executeTakeFirst();

          if (!turn) {
            return jsonError({ message: "Story turn not found", status: HttpStatus.NotFound, },);
          }

          const nextStatus = body.action === "accept" ? TurnStatus.Accepted : TurnStatus.Failed;
          if (
            turn.status !== TurnStatus.Escalated ||
            !turnStatusMachine.canTransition(turn.status, nextStatus,)
          ) {
            return jsonError({ message: "Story turn is not escalated", status: HttpStatus.Conflict, },);
          }

          const now = new Date().toISOString();
          const updated = await db
            .updateTable("story_turns",)
            .set({
              status: nextStatus,
              completed_at: now,
              updated_at: now,
            },)
            .where("id", "=", turn.id,)
            .where("chat_id", "=", params.id,)
            .where("status", "=", TurnStatus.Escalated,)
            .executeTakeFirst();

          if (Number(updated?.numUpdatedRows ?? 0,) === 0) {
            return jsonError({ message: "Story turn is not escalated", status: HttpStatus.Conflict, },);
          }

          return jsonResponse({ ok: true, turnId: turn.id, status: nextStatus, },);
        },),
      {
        body: ResolveEscalationBody,
        response: { 200: ResolveEscalationResponse, ...AuthErrors, 409: ErrorResponse, 422: ErrorResponse, },
      },
    );
}
