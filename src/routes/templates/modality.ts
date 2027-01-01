// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-modality prompt-template routes (FEAT-065 SUB-VIDEO / SUB-AUDIO).
 *
 * Thin facades over the unified template service, mounted per modality:
 * GET/POST/DELETE CRUD under `/api/templates/video|audio`, plus the
 * per-modality apply — the GENERATION entrypoint (render previews stay on
 * the unified `POST /api/templates/:id/apply`, prompt-only). Audio applies
 * dispatch to the ambient audio pipeline; video applies dispatch to the
 * ComfyUI video generation route (epic-video-generation Phase A).
 */
import { Type, } from "@sinclair/typebox";
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { TemplateModality, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { handleAmbientGeneration, } from "../../generation/audio-gen-route";
import {
  createTemplate,
  type CreateTemplateInput,
  deleteTemplate,
  getOwnedTemplate,
  listTemplates,
  serializeTemplateInput,
  TemplateValidationError,
  updateTemplate,
} from "../../generation/template-service";
import { parseTemplatePayload, } from "../../generation/template-types";
import { handleVideoGeneration, } from "../../generation/video-gen-route";
import { createLogger, } from "../../logger";
import { notFound, } from "../../validation/middleware";
import {
  ErrorResponse,
  SuccessResponse,
  TemplateApplyBody,
  TemplateDetailLevelSchema,
  TemplateSummaryResponse,
} from "../../validation/schemas";
import { HttpStatus, internalError, jsonError, jsonResponse, withUserAuth, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";

/** Scene tags accepted per audio apply — matches the ambient route cap. */
const log = createLogger().child({ module: "modality-template-routes", },);

const MAX_AUDIO_TAGS = 8;

/**
 * Create/update bodies: unified fields with an OPTIONAL `modality`. The
 * path pins the modality; the handler rejects a body `modality` that
 * disagrees with it. Declared explicitly (rather than `Omit`) so the
 * optional key survives Elysia's body cleaning.
 */
const ModalityCreateBody = Type.Object({
  modality: Type.Optional(Type.String(),),
  name: Type.String({ minLength: 1, maxLength: 200, },),
  description: Type.Optional(Type.Union([Type.String(), Type.Null(),],),),
  model_family: Type.Optional(Type.Union([Type.String(), Type.Null(),],),),
  detail_level: Type.Optional(TemplateDetailLevelSchema,),
  payload: Type.Unknown(),
},);

const ModalityUpdateBody = Type.Partial(ModalityCreateBody,);
const IdParams = Type.Object({ id: Type.String(), },);

/** 202 submit body: the async video job handle returned by a video apply. */
const VideoSubmitResponse = Type.Object({
  data: Type.Object({ jobId: Type.String(), status: Type.String(), },),
},);

/** Apply responses shared by both modalities. */
const ApplyResponse = {
  200: SuccessResponse,
  400: ErrorResponse,
  401: ErrorResponse,
  404: ErrorResponse,
  500: ErrorResponse,
  501: ErrorResponse,
};

/** Video applies also answer 202 with the async job handle; audio applies never do. */
const VideoApplyResponse = { ...ApplyResponse, 202: VideoSubmitResponse, };

/**
 * Build the CRUD + apply surface for one simple modality (video | audio).
 *
 * Bodies extend the unified fields with an OPTIONAL `modality` (declared
 * explicitly so it survives Elysia's body cleaning); the handler rejects
 * a body that disagrees with the path.
 *
 * @param modality - Modality pinned by the route path
 * @param root0 - Handler options
 * @param root0.database - Kysely database handle
 * @param prefix - Route prefix
 * @returns the mounted CRUD + apply plugin for this modality
 */
export function modalityTemplateRoutes(
  modality: Extract<TemplateModality, "video" | "audio">,
  { database, }: { database: Kysely<DB> },
  prefix = "/api",
) {
  const base = `${prefix}/templates/${modality}`;

  /**
   * 404 unless the template exists, is owned, and matches the route modality.
   * @param id
   * @param userId
   */
  const ownedMatchingRow = async (id: string, userId: string,) => {
    const row = await getOwnedTemplate(database, id, userId,);
    if (!row || row.modality !== modality) { return null; }
    return row;
  };

  /** Audio apply: render the template body into scene tags (ambient pipeline). */
  const renderAudioTags = (body: string, vars: Record<string, string>,): string[] =>
    body
      .replace(/\{\{(\w+)\}\}/g, (_match, name: string,) => vars[name] ?? "",)
      .split(",",)
      .map((tag,) => tag.trim())
      .filter((tag,) => tag.length > 0)
      .slice(0, MAX_AUDIO_TAGS,);

  return new Elysia({ name: `template-modality-${modality}`, },)
    .get(base, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        try {
          const templates = await listTemplates(database, userId, modality,);
          return jsonResponse({ templates, },);
        } catch (error) {
          return internalError(log, "Failed to list templates", error,);
        }
      },), {
      response: { 200: TemplateSummaryResponse, 401: ErrorResponse, 500: ErrorResponse, },
      detail: { summary: `List ${modality} templates`, tags: ["Templates",], },
    },)
    .post(base, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const body = ctx.body as Partial<CreateTemplateInput> & { modality?: string };
        if (body.modality !== undefined && body.modality !== modality) {
          return jsonError({
            message: `Body modality must be "${modality}" or omitted`,
            status: HttpStatus.BadRequest,
          },);
        }

        const input = { ...body, modality, } as CreateTemplateInput;
        const serialized = serializeTemplateInput(input,);
        if (!serialized.ok) {
          return jsonError({ message: serialized.error, status: HttpStatus.BadRequest, },);
        }

        try {
          const row = await createTemplate(database, userId, input,);
          return jsonResponse({ template: row, },);
        } catch (error) {
          return internalError(log, "Failed to create template", error,);
        }
      },), {
      body: ModalityCreateBody,
      response: { 200: SuccessResponse, 400: ErrorResponse, 401: ErrorResponse, 500: ErrorResponse, },
      detail: { summary: `Create a ${modality} template`, tags: ["Templates",], },
    },)
    .get(`${base}/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        try {
          const row = await ownedMatchingRow(ctx.params.id, userId,);
          if (!row) { return notFound("Template not found",); }
          return jsonResponse({
            template: { ...row, payload: parseTemplatePayload(row.payload, row.modality,), isPreset: false, },
          },);
        } catch (error) {
          return internalError(log, "Failed to retrieve template", error,);
        }
      },), {
      params: IdParams,
      response: { 401: ErrorResponse, 404: ErrorResponse, 500: ErrorResponse, },
      detail: { summary: `Retrieve a ${modality} template`, tags: ["Templates",], },
    },)
    .patch(`${base}/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        const patch = ctx.body as Partial<CreateTemplateInput>;
        if (patch.modality !== undefined && patch.modality !== modality) {
          return jsonError({
            message: `Templates cannot move between modalities via this route`,
            status: HttpStatus.BadRequest,
          },);
        }

        // Pre-check before any write: a wrong-modality (or foreign) id must
        // 404 without mutating the row. A DB read failure is logged and
        // answered as a static 500, never misclassified as a client 400.
        try {
          const existing = await ownedMatchingRow(ctx.params.id, userId,);
          if (!existing) { return notFound("Template not found",); }
          const row = await updateTemplate(database, ctx.params.id, userId, patch,);
          if (!row) { return notFound("Template not found",); }
          return jsonResponse({
            template: { ...row, payload: parseTemplatePayload(row.payload, row.modality,), },
          },);
        } catch (error) {
          if (error instanceof TemplateValidationError) {
            return jsonError({
              message: error.message,
              status: HttpStatus.BadRequest,
            },);
          }

          return internalError(log, "Failed to update template", error,);
        }
      },), {
      params: IdParams,
      body: ModalityUpdateBody,
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        500: ErrorResponse,
      },
      detail: { summary: `Update a ${modality} template`, tags: ["Templates",], },
    },)
    .delete(`${base}/:id`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        try {
          const row = await ownedMatchingRow(ctx.params.id, userId,);
          if (!row) { return notFound("Template not found",); }
          await deleteTemplate(database, ctx.params.id, userId,);
          return new Response(null, { status: 204, },);
        } catch (error) {
          return internalError(log, "Failed to delete template", error,);
        }
      },), {
      params: IdParams,
      response: { 204: t.Void(), 401: ErrorResponse, 404: ErrorResponse, 500: ErrorResponse, },
      detail: { summary: `Delete a ${modality} template`, tags: ["Templates",], },
    },)
    .post(`${base}/:id/apply`, (ctx,) =>
      withUserAuth(ctx, async (userId,) => {
        try {
          const row = await ownedMatchingRow(ctx.params.id, userId,);
          if (!row) { return notFound("Template not found",); }

          if (modality === "audio") {
            const body = ctx.body as { context?: Record<string, string>; chatId?: string };
            const payload = parseTemplatePayload(row.payload, "audio",) as { body?: string };
            const tags = renderAudioTags(payload.body ?? "", body.context ?? {},);
            if (tags.length === 0) {
              return jsonError({
                message:
                  "audio template body rendered no scene tags (render previews via POST /api/templates/:id/apply)",
                status: HttpStatus.BadRequest,
              },);
            }

            // Auth, IDOR scoping, generation and asset persistence live in the
            // ambient route handler; this seam only renders + routes.
            const userRole = requestAuth(ctx,).userRole ?? undefined;
            return await handleAmbientGeneration({ tags, chatId: body.chatId, }, database, userId, userRole,);
          }

          // Video apply: render the body into a prompt and dispatch to the video
          // generation route (auth, IDOR scoping, generation and asset persistence
          // live in that handler).
          const body = ctx.body as { context?: Record<string, string>; chatId?: string };
          const payload = parseTemplatePayload(row.payload, "video",) as { body?: string };
          const prompt = (payload.body ?? "")
            .replace(/\{\{(\w+)\}\}/g, (_match, name: string,) => body.context?.[name] ?? "",)
            .trim();

          const userRole = requestAuth(ctx,).userRole ?? undefined;
          return await handleVideoGeneration({ prompt, chatId: body.chatId, }, database, userId, userRole,);
        } catch (error) {
          return internalError(log, "Failed to apply template", error,);
        }
      },), {
      params: IdParams,
      body: TemplateApplyBody,
      response: modality === "video" ? VideoApplyResponse : ApplyResponse,
      detail: {
        summary: modality === "audio"
          ? `Apply an audio template (generate)`
          : `Apply a video template (generate via ComfyUI)`,
        tags: ["Templates",],
      },
    },);
}
