// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type Context, Elysia, } from "elysia";
import { createChat, getChatSetupTemplate, } from "../../chat/service";
import { withTransaction, } from "../../db/transaction";
import type { TranslatorFn, } from "../../i18n/types";
import { canAccessNsfw, getActorContentRating, isNsfwRating, } from "../../middleware/nsfw-gate";
import { can, } from "../../users/permissions";
import { jsonParseOr, } from "../../utils";
import { ChatCreateBody, ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import {
  badRequestResponse as badRequest,
  forbiddenResponse as forbidden,
  jsonCreated,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { enforceAgeGate, } from "../messages/guards";
import { seedWelcomeMessages, triggerWelcomeAutoGeneration, } from "./create-seed";
import { resolveVariantOverrides, } from "./create-variant";
import type { HandlerOpts, } from "./types";

/** Auth fields injected by the global derive; kept out of Elysia's inferred ctx. */
interface AuthContext {
  userId: string | null;
  userRole: string | null;
  t?: TranslatorFn;
  rawBodyText?: string;
}
type Ctx = Context & AuthContext;

// ── Helpers (extracted for cognitive complexity) ────────────

/**
 * @param ctx
 * @param ctx.rawBodyText
 */
function parseRawBody(ctx: { rawBodyText?: string },): Record<string, unknown> {
  const rawText = ctx.rawBodyText;
  return rawText ? jsonParseOr(rawText, {},) : {};
}

/**
 * @param database
 * @param body
 * @param body.templateId
 * @param rawBody
 * @param hasExplicit
 */
async function resolveTemplate(
  database: HandlerOpts["database"],
  body: { templateId?: string },
  rawBody: Record<string, unknown>,
  hasExplicit: (key: string,) => boolean,
) {
  if (!body.templateId && !hasExplicit("templateId",)) { return null; }
  const templateId = body.templateId ?? (rawBody.templateId as string | undefined);
  return templateId ? await getChatSetupTemplate(database, templateId,) : null;
}

/**
 * Check NSFW access for chat participants.
 * Blocks creation if user cannot access NSFW and any participant is NSFW-rated.
 * @param opts
 * @param userId
 * @param participantIds
 */
async function checkNsfwAccessForParticipants(
  opts: HandlerOpts,
  userId: string,
  participantIds: string[] | undefined,
): Promise<Response | null> {
  if (!participantIds || participantIds.length === 0) { return null; }
  const userAccess = await canAccessNsfw(opts.database, opts.config, userId,);
  if (userAccess.allowed) { return null; }
  for (const pid of participantIds) {
    const rating = await getActorContentRating(opts.database, pid,);
    if (isNsfwRating(rating,)) {
      return forbidden(`NSFW access denied: ${userAccess.reason}`,);
    }
  }

  return null;
}

/**
 * Resolve which requested participant ids have no `actors` row.
 *
 * `chat_participants.actor_id` references `actors.id`, so an unknown id is a
 * caller error — it must be reported instead of silently dropped.
 * @param database
 * @param participantIds
 * @returns The unknown ids (empty when every id exists)
 */
async function findUnknownParticipantIds(
  database: HandlerOpts["database"],
  participantIds: string[] | undefined,
): Promise<string[]> {
  if (!participantIds || participantIds.length === 0) { return []; }
  const ids = [...new Set(participantIds,),];
  const rows = await database
    .selectFrom("actors",)
    .select("id",)
    .where("id", "in", ids,)
    .execute();

  const known = new Set(rows.map((row,) => row.id),);
  return ids.filter((id,) => !known.has(id,));
}

/**
 * Resolve requested participant ids the caller does not own.
 *
 * Ownership is either link, matching `resolveActorAccess`
 * (`src/routes/actor-access.ts`): `actors.user_id = userId` (the caller's
 * persona actors) or `actors.owner_id = userId` (characters the caller
 * owns). Call only after `findUnknownParticipantIds` so every id here has
 * an `actors` row.
 * @param database
 * @param userId
 * @param participantIds
 * @returns The foreign-owned ids (empty when the caller owns every id)
 */
async function findForeignParticipantIds(
  database: HandlerOpts["database"],
  userId: string,
  participantIds: string[] | undefined,
): Promise<string[]> {
  if (!participantIds || participantIds.length === 0) { return []; }
  const ids = [...new Set(participantIds,),];
  const rows = await database
    .selectFrom("actors",)
    .select(["id", "user_id", "owner_id",],)
    .where("id", "in", ids,)
    .execute();

  return rows
    .filter((row,) => row.user_id !== userId && row.owner_id !== userId)
    .map((row,) => row.id);
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { post: { body: { ...; }; params: {}; query: unknown; headers: unknown; response: { ...; }; }; }; }; }, { .....}
 */
export function createRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chats-create", },)
      .post(
        `${prefix}/chats`,
        async (ctx,) => {
          const c = ctx as Ctx;
          const userId = requireUserId(c,);
          if (typeof userId !== "string") { return userId; }
          if (!can(c.userRole, "chat.create",)) {
            return forbidden(c.t?.("errors.forbidden",) ?? "Forbidden",);
          }

          const ageError = await enforceAgeGate(database, userId,);
          if (ageError) { return ageError; }

          const body = ctx.body as typeof ChatCreateBody.static;

          // ── Participant validation ──────────────────────────
          // Every requested participant must be an existing actor; an unknown
          // id is rejected here instead of failing deep in the service layer.
          const unknownParticipantIds = await findUnknownParticipantIds(database, body.participantIds,);
          if (unknownParticipantIds.length > 0) {
            return badRequest(`Unknown participant actor id(s): ${unknownParticipantIds.join(", ",)}`,);
          }

          // Trust boundary (parity with POST /chats/:id/participants):
          // every requested participant must belong to the caller —
          // `actors.user_id = userId` OR `actors.owner_id = userId`, the
          // same predicate as `resolveActorAccess`. Unknown ids already
          // returned 400 above; foreign ids are 403 before any write.
          const foreignParticipantIds = await findForeignParticipantIds(database, userId, body.participantIds,);
          if (foreignParticipantIds.length > 0) {
            return forbidden(`Participant actor(s) not owned by caller: ${foreignParticipantIds.join(", ",)}`,);
          }

          // ── NSFW access gate ─────────────────────────────────
          const nsfwError = await checkNsfwAccessForParticipants(opts, userId, body.participantIds,);
          if (nsfwError) { return nsfwError; }
          const rawBody = parseRawBody(c,);
          const hasExplicit = (key: string,) => key in rawBody;

          const template = await resolveTemplate(database, body, rawBody, hasExplicit,);
          if (template === null && (body.templateId || hasExplicit("templateId",))) {
            return notFound("Chat setup template not found",);
          }

          // ── Variant validation: optional `variant` field that pins the
          // (type, mode, purpose) triple to the canonical taxonomy table.
          // The variant outranks the template's preset mode — only an explicit
          // caller `mode`/`purpose` has to agree with the table.
          const variantOverride = resolveVariantOverrides(rawBody, body, hasExplicit,);

          if (variantOverride.error) { return badRequest(variantOverride.error,); }
          const resolvedType = variantOverride.resolvedType;
          const resolvedMode = variantOverride.resolvedMode;
          const resolvedPurpose = variantOverride.resolvedPurpose;
          const resolvedGmConfig = variantOverride.resolvedGmConfig;
          const resolvedMaxTurns = variantOverride.resolvedMaxTurns;
          const resolvedAutoAdvance = variantOverride.resolvedAutoAdvance;
          const resolvedTalkativity = variantOverride.resolvedTalkativity;
          const resolvedPromptOverride = variantOverride.resolvedPromptOverride;

          // Chat + greeting seeding commit atomically: a greeting failure
          // rolls the chat back instead of leaving a partial chat behind.
          // Auto-generation is deferred until after this commit (it reads
          // the chat row and must not observe uncommitted state).
          const { newChatId, shouldAutoGenerate, } = await withTransaction(database, async (trx,) => {
            const createdChatId = await createChat(trx, {
              name: body.name,
              type: resolvedType ?? body.type,
              mode: resolvedMode ?? (hasExplicit("mode",) ? body.mode : template?.mode ?? undefined),
              createdBy: userId,
              worldId: hasExplicit("worldId",) ? body.worldId : template?.world_id ?? undefined,
              currentLocationId: body.currentLocationId,
              turnStrategy: hasExplicit("turnStrategy",) ? body.turnStrategy : template?.turn_strategy ?? undefined,
              participantIds: body.participantIds,
              gmConfig: resolvedGmConfig ?? (hasExplicit("gmConfig",)
                ? body.gmConfig
                : (template?.gm_config ? jsonParseOr(template.gm_config, {},) : undefined)),
              renderingOverride: hasExplicit("renderingOverride",)
                ? body.renderingOverride
                : (template
                  ? (jsonParseOr<Record<string, unknown>>(template.gm_config ?? "{}", {},).renderingOverride ===
                      "visual_novel"
                    ? "visual_novel"
                    : null)
                  : undefined),
              visibility: hasExplicit("visibility",)
                ? body.visibility
                : (template?.visibility ?? undefined),
              // Elysia fills an absent optional enum with its first member (`none`),
              // so only a caller-sent tier is explicit; absent falls to the service default.
              encryptionLevel: hasExplicit("encryptionLevel",) ? body.encryptionLevel : undefined,
              templateId: template?.id,
              purpose: resolvedPurpose ?? (hasExplicit("purpose",) ? body.purpose : undefined),
              maxTurns: resolvedMaxTurns ?? (hasExplicit("maxTurns",) ? body.maxTurns : undefined),
              autoAdvance: resolvedAutoAdvance ?? (hasExplicit("autoAdvance",) ? body.autoAdvance : undefined),
              talkativity: resolvedTalkativity ?? (hasExplicit("talkativity",) ? body.talkativity : undefined),
              memoryCarry: hasExplicit("memoryCarry",) ? body.memoryCarry : undefined,
              memoryCarryIds: hasExplicit("memoryCarryIds",) ? body.memoryCarryIds : undefined,
              promptOverride: resolvedPromptOverride ??
                (hasExplicit("promptOverride",) ? body.promptOverride : undefined),
            },);

            const autoGenerate = await seedWelcomeMessages(trx, createdChatId, body, opts, userId,);
            return { newChatId: createdChatId, shouldAutoGenerate: autoGenerate, };
          },);

          if (shouldAutoGenerate) { triggerWelcomeAutoGeneration(opts, newChatId, userId,); }

          return jsonCreated({ id: newChatId, },);
        },
        {
          body: ChatCreateBody,
          response: {
            201: SuccessResponse,
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
          },
        },
      )
  );
}
