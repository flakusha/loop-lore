// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generic random-encounter endpoints (059). Unrelated to the NSFW
 * encounter CRUD in ./rpg/encounters — different tables, different routes.
 *
 *   GET    /api/worlds/:worldId/encounter-templates
 *   POST   /api/worlds/:worldId/encounters/roll
 *   POST   /api/worlds/:worldId/encounters/:rollId/outcome
 *   GET    /api/worlds/:worldId/encounters/context
 *
 * Every route here takes `requireWorldAccess`, not the owner gate: rolling
 * an encounter and annotating its outcome are things any member of the
 * world does during play. Only writing templates is owner territory, and
 * that lives on the templates POST.
 */
import { Elysia, t, } from "elysia";
import type { Insertable, } from "kysely";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { jsonStringifyOr, } from "../../utils";
import {
  EncounterTemplateStateSchema,
  EncounterTravelPhaseSchema,
  EncounterTriggerTypeSchema,
  EncounterTypeSchema,
} from "../../validation/db-schemas";
import { ErrorResponse, } from "../../validation/schemas";
import { buildEncounterContext, } from "../../worlds/encounter-context";
import { EncounterError, recordEncounterOutcome, rollEncounter, } from "../../worlds/random-encounters";
import {
  extractAuth,
  HttpStatus,
  internalError,
  jsonCreated,
  jsonError,
  jsonResponse,
  routeSpec,
} from "../http-utils";
import { checkChatOwnership, } from "../http-utils/chat-ownership";
import { requireWorldAccess, requireWorldOwner, } from "./access";
import type { HandleOpts, } from "./types";

/** Body of the template creation POST (owner only). */
const CreateTemplateBody = t.Object({
  name: t.String({ minLength: 1, },),
  type: t.Optional(EncounterTypeSchema,),
  triggerType: t.Optional(EncounterTriggerTypeSchema,),
  triggerChance: t.Optional(t.Number({ minimum: 0, maximum: 1, },),),
  cooldownSeconds: t.Optional(t.Number(),),
  difficulty: t.Optional(t.Number({ minimum: 0, maximum: 100, },),),
  requirements: t.Optional(t.Record(t.String(), t.Unknown(),),),
  rewards: t.Optional(t.Record(t.String(), t.Unknown(),),),
  consequences: t.Optional(t.Record(t.String(), t.Unknown(),),),
  storyNotes: t.Optional(t.Nullable(t.String(),),),
  assistantDriven: t.Optional(t.UnionEnum(["automatic", "assistant",],),),
  travelPhase: t.Optional(t.Nullable(EncounterTravelPhaseSchema,),),
  active: t.Optional(EncounterTemplateStateSchema,),
},);

/** Body of the roll POST. */
const RollBody = t.Object({
  triggerType: EncounterTriggerTypeSchema,
  rngSeed: t.Number(),
  locationId: t.Optional(t.String(),),
  travelPhase: t.Optional(EncounterTravelPhaseSchema,),
},);

/** Body of the outcome POST. `chatId` converts a combat outcome into a battle. */
const OutcomeBody = t.Object({
  outcome: t.Record(t.String(), t.Unknown(),),
  chatId: t.Optional(t.String(),),
  createdBy: t.Optional(t.String(),),
  ambush: t.Optional(t.Boolean(),),
},);

/** Query of the context GET. */
const ContextQuery = t.Object({ templateId: t.String(), locationId: t.Optional(t.String(),), },);

/**
 * Map an engine failure onto the shared JSON error envelope: a missing world
 * or roll is a static 404; anything else is logged server-side as a static 500.
 * @param error caught failure
 * @param operation - what failed (log only, never sent on the wire)
 * @returns Response
 */
function encounterError(error: unknown, operation: string,): Response {
  if (error instanceof EncounterError) {
    return jsonError({ message: "Encounter not found", status: HttpStatus.NotFound, },);
  }

  return internalError(getLogger(), operation, error,);
}

/**
 * Generic random-encounter routes (059).
 * @param opts shared route options (database, config)
 * @param prefix route prefix, `/api` by default
 * @returns the Elysia plugin exposing the encounter endpoints
 */
export function encounterRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "worlds-encounters", },)
    .get(
      `${prefix}/worlds/:worldId/encounter-templates`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        const templates = await database
          .selectFrom("encounter_templates",)
          .selectAll()
          .where((eb,) => eb.or([eb("world_id", "is", null,), eb("world_id", "=", ctx.params.worldId,),],))
          .orderBy("id", "asc",)
          .execute();

        return jsonResponse({ data: templates, },);
      },
      routeSpec({
        response: { 200: t.Object({ data: t.Array(t.Any(),), },), 403: ErrorResponse, 500: ErrorResponse, },
        summary: "List encounter templates",
        description: "This world's templates plus the global (world-less) ones it may roll.",
        tags: ["Worlds",],
      },),
    )
    .post(
      `${prefix}/worlds/:worldId/encounter-templates`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldOwner(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        // Typed off the TypeBox schema Elysia already validated against: the
        // insert below must typecheck against the real Kysely column types.
        const body = ctx.body as typeof CreateTemplateBody.static;
        const values: Insertable<DB["encounter_templates"]> = {
          world_id: ctx.params.worldId,
          name: body.name,
          type: body.type ?? "event",
          trigger_type: body.triggerType ?? "random",
          trigger_chance: body.triggerChance ?? 0,
          cooldown_seconds: body.cooldownSeconds ?? 0,
          difficulty: body.difficulty ?? 0,
          requirements: jsonStringifyOr(body.requirements ?? {},),
          rewards: jsonStringifyOr(body.rewards ?? {},),
          consequences: jsonStringifyOr(body.consequences ?? {},),
          story_notes: body.storyNotes ?? null,
          assistant_driven: body.assistantDriven ?? "automatic",
          travel_phase: body.travelPhase ?? null,
          active: body.active ?? "enabled",
        };

        const row = await database.insertInto("encounter_templates",).values(values,)
          .returningAll()
          .executeTakeFirstOrThrow();

        return jsonCreated({ data: row, },);
      },
      {
        body: CreateTemplateBody,
        ...routeSpec({
          response: { 201: t.Object({ data: t.Any(), },), 403: ErrorResponse, 500: ErrorResponse, },
          summary: "Create an encounter template",
          description: "Add a world-scoped template to this world's roll pool.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/encounters/roll`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        try {
          const result = await rollEncounter({
            db: database,
            input: {
              worldId: ctx.params.worldId,
              triggerType: ctx.body.triggerType,
              travelPhase: ctx.body.travelPhase,
              rngSeed: ctx.body.rngSeed,
              locationId: ctx.body.locationId,
              now: new Date(),
            },
          },);

          return jsonResponse({ data: result, },);
        } catch (error) {
          return encounterError(error, "Failed to roll encounter",);
        }
      },
      {
        body: RollBody,
        ...routeSpec({
          response: { 200: t.Object({ data: t.Any(), },), 400: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, },
          summary: "Roll for a random encounter",
          description: "Seeded, cooldown-aware draw from this world's template pool. Same seed, same pick.",
          tags: ["Worlds",],
        },),
      },
    )
    .post(
      `${prefix}/worlds/:worldId/encounters/:rollId/outcome`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        const body = ctx.body as typeof OutcomeBody.static;
        if (body.chatId) {
          const ownsChat = await checkChatOwnership(database, body.chatId, userId, userRole,);
          if (!ownsChat) {
            return jsonError({ message: "Chat not found", status: HttpStatus.NotFound, },);
          }

          const chat = await database
            .selectFrom("chats",)
            .select("world_id",)
            .where("id", "=", body.chatId,)
            .executeTakeFirst();

          if (chat?.world_id !== ctx.params.worldId) {
            return jsonError({ message: "Chat not found", status: HttpStatus.NotFound, },);
          }
        }

        try {
          const recorded = await recordEncounterOutcome({
            db: database,
            worldId: ctx.params.worldId,
            rollId: ctx.params.rollId,
            outcome: body.outcome,
          },);

          // B1: combat-outcome → battle conversion (opt-in per call).
          let converted: { battleId: string | null; reason?: string } | undefined;
          if (body.chatId) {
            const { startBattleFromEncounter, } = await import("../../rpg/service/battles/triggers.js");
            const template = await database
              .selectFrom("encounter_templates",)
              .selectAll()
              .where("id", "=", recorded.template_id,)
              .executeTakeFirst();

            if (template) {
              const started = await startBattleFromEncounter({
                db: database,
                chatId: body.chatId,
                worldId: ctx.params.worldId,
                createdBy: userId ?? "",
                template,
                ambush: body.ambush ?? false,
              },);

              converted = started.battle
                ? { battleId: started.battle.id, }
                : { battleId: null, reason: started.reason, };
            }
          }

          return jsonResponse({ data: { ...recorded, converted, }, },);
        } catch (error) {
          return encounterError(error, "Failed to record encounter outcome",);
        }
      },
      {
        body: OutcomeBody,
        ...routeSpec({
          response: { 200: t.Object({ data: t.Any(), },), 400: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, },
          summary: "Record an encounter outcome",
          description: "Attach the resolved result to a recorded roll.",
          tags: ["Worlds",],
        },),
      },
    )
    .get(
      `${prefix}/worlds/:worldId/encounters/context`,
      async (ctx,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const worldErr = await requireWorldAccess(database, ctx.params.worldId, userId, userRole,);
        if (worldErr) { return worldErr; }

        // Visibility rule must match the pool and the templates GET: this
        // world's templates plus the global ones. A bare id lookup would
        // hand back another world's story notes to any member.
        const template = await database
          .selectFrom("encounter_templates",)
          .selectAll()
          .where("id", "=", ctx.query.templateId,)
          .where((eb,) => eb.or([eb("world_id", "is", null,), eb("world_id", "=", ctx.params.worldId,),],))
          .executeTakeFirst();

        if (template === undefined) {
          return jsonError({ message: "encounter template not found", status: HttpStatus.NotFound, },);
        }

        return jsonResponse({
          data: await buildEncounterContext({ db: database, worldId: ctx.params.worldId, template, },),
        },);
      },
      {
        query: ContextQuery,
        ...routeSpec({
          response: { 200: t.Object({ data: t.Any(), },), 403: ErrorResponse, 500: ErrorResponse, },
          summary: "Build encounter context",
          description: "Story notes, rewards and recent world events for one template, ready for the GM.",
          tags: ["Worlds",],
        },),
      },
    );
}
