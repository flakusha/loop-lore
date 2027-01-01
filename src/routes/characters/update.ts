// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 280
// cohesive route handler: asset-ownership gates and transactional voice attach

import { Elysia, } from "elysia";
import { requireAssetOwner, } from "../../assets/controller";
import { parseAlternateGreetings, } from "../../characters/greetings";
import { assertNoCrossBoundaryWrite, } from "../../characters/world-boundary";
import { updateWithVersionCheck, } from "../../db/optimistic-locking";
import { can, } from "../../users/permissions";
import { safeJsonStringify, } from "../../utils";
import {
  ActorIdParams,
  ActorUpdateBody,
  ErrorResponse,
  SuccessResponse,
} from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { type ActorPinPayload, settingsWithActorPin, } from "./actor-pin";
import type { HandlerOpts, } from "./types";
import { clampFocusPercent, rejectClearedCharacterFields, } from "./update-helpers";
import {
  attachVoiceSample,
  removeVoiceSample,
  settingsWithVoiceDescription,
  VOICE_DESCRIPTION_MAX_CHARS,
  voiceAttachError,
} from "./voice";

/**
 * @param opts - handler options (database)
 * @param prefix - route prefix
 * @returns the Elysia character-update routes
 */
export function updateRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  const rollback = Symbol("voice-attach-rollback",);

  return new Elysia({ name: "characters-update", },)
    .put(
      `${prefix}/actors/:actorId`,
      async (ctx,) => {
        const auth = requestAuth(ctx,);
        const { settings, contentVersion, } = ctx.body as { settings?: unknown; contentVersion?: number };
        const userId = requireUserId(auth,);
        if (typeof userId !== "string") { return userId; }

        const actor = await database
          .selectFrom("actors",)
          .selectAll()
          .where("id", "=", ctx.params.actorId,)
          .executeTakeFirst();

        if (!actor) {
          return jsonError({
            message: auth.t?.("characters.actorNotFound",) ?? "Actor not found",
            status: HttpStatus.NotFound,
          },);
        }

        const isOwner = actor.owner_id === userId;
        const canEdit = isOwner
          ? (can(auth.userRole, "character.edit_own",) || can(auth.userRole, "character.edit_any",))
          : can(auth.userRole, "character.edit_any",);

        if (!canEdit) {
          return jsonError({ message: auth.t?.("errors.forbidden",) ?? "Forbidden", status: HttpStatus.Forbidden, },);
        }

        // CHAR-1: optimistic concurrency version is REQUIRED. Without it,
        // concurrent edits silently overwrite each other (last-write-wins).
        // Clients send `contentVersion` from the prior GET response.
        if (contentVersion === undefined) {
          return jsonError({
            message: auth.t?.("characters.contentVersionRequired",) ??
              "contentVersion is required for concurrent-edit safety. Re-fetch the actor and retry.",
            status: HttpStatus.BadRequest,
          },);
        }

        if (contentVersion !== actor.row_version) {
          return jsonError({
            message: "Version conflict: record was modified by another process",
            status: HttpStatus.Conflict,
          },);
        }

        // TASK-031: character/world boundary. A body carrying world-owned
        // fields is misdirected (the handler would silently drop them) -
        // reject it and point the client at the world API instead.
        const boundary = assertNoCrossBoundaryWrite(
          "character",
          Object.keys(ctx.body as Record<string, unknown>,),
        );

        if (!boundary.ok) {
          return jsonError({ message: boundary.error.message, status: HttpStatus.UnprocessableEntity, },);
        }

        const { avatarAssetId, voiceDescription, voiceSampleAssetId, removeVoiceSample: removeRequested, } = ctx
          .body as {
            avatarAssetId?: unknown;
            voiceDescription?: unknown;
            voiceSampleAssetId?: unknown;
            removeVoiceSample?: unknown;
          };

        if (
          (voiceDescription !== undefined && typeof voiceDescription !== "string") ||
          (voiceSampleAssetId !== undefined && voiceSampleAssetId !== null && typeof voiceSampleAssetId !== "string") ||
          (removeRequested !== undefined && typeof removeRequested !== "boolean")
        ) {
          return jsonError({ message: "Invalid voice field", status: HttpStatus.UnprocessableEntity, },);
        }

        if (typeof voiceDescription === "string" && voiceDescription.length > VOICE_DESCRIPTION_MAX_CHARS) {
          return jsonError({
            message: `Voice description exceeds ${VOICE_DESCRIPTION_MAX_CHARS} characters`,
            status: HttpStatus.UnprocessableEntity,
          },);
        }

        const updates = buildActorUpdates(ctx.body,);
        // Spec-required fields (description/personality/appearance + wardrobe) are
        // enforced at the import/validator layer, not on partial PUTs: actors rows
        // double as skeletal drafts and legacy rows predate the wardrobe columns.
        // Only validate internal consistency when the request touches the wardrobe,
        // merging single-half updates with the stored row so a defaultOutfit-only
        // save validates against existing outfits (and vice versa).
        // Type-agnostic: POST /api/actors defaults actor_type to "user", so a
        // character check here would never fire; the pair check is valid for any
        // actor carrying wardrobe fields.
        const cleared = rejectClearedCharacterFields(ctx.body, actor,);
        if (cleared) {
          return jsonError({ message: cleared, status: HttpStatus.BadRequest, },);
        }

        if (settings !== undefined) {
          const settingsResult = safeJsonStringify(settings,);
          if (!settingsResult.ok) {
            return jsonError({
              message: auth.t?.("users.invalidSettingsData",) ?? "Invalid settings data",
              status: HttpStatus.BadRequest,
            },);
          }

          updates.settings = settingsResult.value;
        }

        if (voiceDescription !== undefined) {
          const currentSettings = typeof updates.settings === "string" ? updates.settings : actor.settings;
          const merged = settingsWithVoiceDescription(currentSettings, voiceDescription,);
          if (!merged) {
            return jsonError({ message: "Invalid settings data", status: HttpStatus.BadRequest, },);
          }

          updates.settings = merged;
        }

        // Per-actor provider/model pin (autorouting write path): merged
        // into actors.settings through the same seam as the voice
        // description. Trimmed non-empty strings set the pin; null/empty
        // clears it (falls through to the chat pin, then Auto).
        const actorPin = (ctx.body as { actorPin?: ActorPinPayload }).actorPin;
        if (actorPin !== undefined) {
          const currentSettings = typeof updates.settings === "string" ? updates.settings : actor.settings;
          const merged = settingsWithActorPin(currentSettings, actorPin,);
          if (!merged) {
            return jsonError({ message: "Invalid settings data", status: HttpStatus.BadRequest, },);
          }

          updates.settings = merged;
        }

        if (typeof avatarAssetId === "string" && avatarAssetId !== "") {
          const ownedAvatar = await requireAssetOwner(database, avatarAssetId, userId,);
          if (ownedAvatar instanceof Response) { return ownedAvatar; }
        }

        let failure: Response | undefined;

        try {
          await database.transaction().execute(async (trx,) => {
            // Use optimistic locking
            const result = await updateWithVersionCheck(
              trx,
              "actors",
              ctx.params.actorId,
              actor.row_version,
              updates,
            );

            if (!result.ok) {
              failure = jsonError({ message: result.error ?? "Update failed", status: HttpStatus.Conflict, },);
              return;
            }

            if (typeof voiceSampleAssetId === "string" && voiceSampleAssetId !== "") {
              const attached = await attachVoiceSample({
                database: trx,
                actorId: ctx.params.actorId,
                assetId: voiceSampleAssetId,
                userId,
                userRole: auth.userRole,
              },);

              if (!attached.ok) {
                failure = voiceAttachError(attached.reason,);
                throw rollback;
              }
            } else if (removeRequested === true) {
              await removeVoiceSample({ database: trx, actorId: ctx.params.actorId, },);
            }
          },);
        } catch (error) {
          if (error !== rollback) { throw error; }
        }

        if (failure) { return failure; }

        return jsonResponse({ ok: true, contentVersion: actor.row_version + 1, },);
      },
      {
        params: ActorIdParams,
        body: ActorUpdateBody,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Update actor",
          description: "Update a character or actor. Owner or admin only.",
          tags: ["Characters",],
        },
      },
    );
}

/**
 * Assemble the update column map from the request body (non-empty fields).
 * @param body - validated update body
 * @returns the column update map
 */
function buildActorUpdates(
  body: Record<string, unknown>,
): Record<string, unknown> {
  const updates: Record<string, unknown> = {};
  const {
    displayName,
    description,
    systemPrompt,
    agentRole,
    avatarAssetId,
    contentRating,
    personality,
    appearance,
    defaultOutfit,
    outfits,
    welcomeMessage,
    alternateGreetings,
    mesExample,
    scenario,
    postHistoryInstructions,
    creatorNotes,
    creator,
    characterVersion,
    growthMode,
    llmAssistEnabled,
    avatarFocusX,
    avatarFocusY,
  } = body;

  if (displayName) { updates.display_name = displayName; }
  if (description) { updates.description = description; }
  if (systemPrompt) { updates.system_prompt = systemPrompt; }
  if (agentRole !== undefined) { updates.agent_role = agentRole; }
  if (avatarAssetId !== undefined) { updates.avatar_asset_id = avatarAssetId; }
  if (contentRating !== undefined) { updates.content_rating = contentRating; }
  if (personality) { updates.personality = personality; }
  if (appearance) { updates.appearance = appearance; }
  if (defaultOutfit !== undefined) { updates.default_outfit = defaultOutfit; }
  if (outfits !== undefined) { updates.outfits = outfits; }
  if (welcomeMessage) { updates.welcome_message = welcomeMessage; }
  if (alternateGreetings !== undefined) {
    // Reuse the picker's normalizer (drops blanks, accepts either shape);
    // the schema already bounds count and per-greeting length.
    const encoded = safeJsonStringify(parseAlternateGreetings(alternateGreetings,),);
    if (encoded.ok) { updates.alternate_greetings = encoded.value; }
  }

  if (mesExample) { updates.mes_example = mesExample; }
  if (scenario) { updates.scenario = scenario; }
  if (postHistoryInstructions) { updates.post_history_instructions = postHistoryInstructions; }
  if (creatorNotes) { updates.creator_notes = creatorNotes; }
  if (creator) { updates.creator = creator; }
  if (characterVersion) { updates.character_version = characterVersion; }
  if (growthMode !== undefined) { updates.growth_mode = growthMode; }
  if (llmAssistEnabled !== undefined) { updates.llm_assist_enabled = llmAssistEnabled ? 1 : 0; }
  if (avatarFocusX !== undefined) { updates.avatar_focus_x = clampFocusPercent(avatarFocusX,); }
  if (avatarFocusY !== undefined) { updates.avatar_focus_y = clampFocusPercent(avatarFocusY,); }
  return updates;
}
