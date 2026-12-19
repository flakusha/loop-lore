// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type Context, Elysia, t, } from "elysia";
import { linkAsset, } from "../../assets/service/links";
import { ActorType, AgentType, AssetLinkEntity, } from "../../db/enums";
import type { TranslatorFn, } from "../../i18n/types";
import { can, } from "../../users/permissions";
import { jsonStringifyOr, uid, } from "../../utils";
import {
  ActorCreateBody,
  ErrorResponse,
} from "../../validation/schemas";
import { forbiddenResponse, jsonCreated, requireUserId, } from "../http-utils";
import type { AuthContext as CanonicalAuthContext, } from "../http-utils/handler-context";
import type { HandlerOpts, } from "./types";
import {
  attachVoiceSample,
  settingsWithVoiceDescription,
  VOICE_DESCRIPTION_MAX_CHARS,
  voiceAttachError,
} from "./voice";

/** Auth fields injected by the global derive; kept out of Elysia's inferred ctx. */
interface AuthContext extends CanonicalAuthContext {
  t?: TranslatorFn;
}
type Ctx = Context & AuthContext;

/** Voice fields accepted alongside the base actor body. */
const VoiceCreateBody = t.Object({
  voiceDescription: t.Optional(t.String({ maxLength: VOICE_DESCRIPTION_MAX_CHARS, },),),
  voiceSampleAssetId: t.Optional(t.Nullable(t.String(),),),
},);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { post: { body: { ...; }; params: {}; query: unknown; headers: unknown; response: { ...; }; }; }; }; }, { ....}
 */
export function createRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  // Test seam: defaults to the real asset-link writer. Mocking the module instead
  // would be process-global (Bun's `mock.module` has no unmock) and silently
  // disabled attachment linking for every later test file in the run.
  const writeLink = opts.linkAsset ?? linkAsset;

  return new Elysia({ name: "characters-create", },)
    .post(
      `${prefix}/actors`,
      async (ctx,) => {
        const c = ctx as unknown as Ctx;
        const userId = requireUserId(c,);
        if (typeof userId !== "string") { return userId; }
        if (!can(c.userRole, "character.create",)) {
          return forbiddenResponse(c.t?.("errors.forbidden",) ?? "Forbidden",);
        }

        const {
          displayName,
          tags,
          actorType,
          agentType,
          agentRole,
          contentRating,
          description,
          personality,
          appearance,
          defaultOutfit,
          outfits,
          scenario,
          welcomeMessage,
          systemPrompt,
        } = ctx.body;

        const assetId = (ctx.body as { assetId?: string | null }).assetId ?? null;
        const { voiceDescription, voiceSampleAssetId, } = ctx.body as {
          voiceDescription?: string;
          voiceSampleAssetId?: string | null;
        };

        // Spec mandatory set (description/personality/appearance + wardrobe) is
        // enforced at the import/validator layer (parser strict gate,
        // validator outfits/personality, assistant gates), not here: this is a
        // low-level actor endpoint also used for skeletal drafts, narrator/user/
        // system actors, and participant stubs.
        const parsedTags: string[] = [];
        if (tags) {
          for (const tagItem of tags.split(",",)) {
            const trimmed = tagItem.trim();
            if (trimmed) { parsedTags.push(trimmed,); }
          }
        }

        const baseSettings = parsedTags.length > 0 ? jsonStringifyOr({ tags: parsedTags, },) : "{}";
        const settings = settingsWithVoiceDescription(baseSettings, voiceDescription,) ?? "{}";
        const id = uid();
        await database
          .insertInto("actors",)
          .values({
            id,
            actor_type: actorType ?? ActorType.Character,
            display_name: displayName,
            user_id: userId,
            owner_id: userId,
            agent_type: agentType ?? AgentType.Ai,
            agent_role: agentRole ?? null,
            content_rating: contentRating ?? "sfw",
            description: description ?? null,
            personality: personality ?? null,
            appearance: appearance ?? null,
            default_outfit: defaultOutfit ?? null,
            outfits: outfits ?? null,
            scenario: scenario ?? null,
            welcome_message: welcomeMessage ?? null,
            system_prompt: systemPrompt ?? null,
            settings,
            import_spec: "raw",
            data_source_format: "json",
            data_raw: null,
            row_version: 0,
          },)
          .execute();

        if (assetId) {
          await writeLink({
            database,
            assetId,
            link: { entityType: AssetLinkEntity.Actor, entityId: id, label: "avatar", },
          },);
        }

        if (voiceSampleAssetId) {
          const attached = await attachVoiceSample({
            database,
            actorId: id,
            assetId: voiceSampleAssetId,
            userId,
            userRole: c.userRole,
          },);

          if (!attached.ok) { return voiceAttachError(attached.reason,); }
        }

        return jsonCreated({ id, },);
      },
      {
        body: t.Intersect([ActorCreateBody, VoiceCreateBody,],),
        response: {
          201: t.Object({ id: t.String(), },),
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Create actor",
          description: "Create a new character or actor. Requires authentication.",
          tags: ["Characters",],
        },
      },
    );
}
