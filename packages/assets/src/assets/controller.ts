// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 625

/**
 * Asset Controller
 *
 * Route handlers for asset CRUD operations.
 * Delegates to asset service for business logic.
 *
 *   GET    /api/assets              — list assets (paginated, filterable)
 *   POST   /api/assets              — upload new asset (multipart)
 *   GET    /api/assets/:id          — get asset metadata
 *   GET    /api/assets/:id/raw      — serve original file
 *   GET    /api/assets/:id/download — download file (attachment)
 *   GET    /api/assets/:id/thumb    — serve thumbnail
 *   GET    /api/assets/:id/compressed — serve compressed variant
 *   POST   /api/assets/:id/signed-url/:action — mint time-limited signed URL
 *   DELETE /api/assets/:id          — delete asset
 *   POST   /api/assets/:id/links    — link to entity
 *   DELETE /api/assets/:id/links/:linkId — unlink from entity
 *   GET    /api/assets/:id/transform — resolved framing metadata (?context=)
 *   PUT    /api/assets/:id/transform — upsert framing metadata (owner only)
 */

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../../../src/config/schema";
import { deriveChatKeyForChat, getSmk, } from "../../../../src/crypto";
import type { ChatKey, } from "../../../../src/crypto/chat-keys";
import { AssetAlphaStatus, AssetVisibility, TransformContext, } from "../../../../src/db/enums";
import { AssetLinkEntity, } from "../../../../src/db/enums";
import type { DB, } from "../../../../src/db/schema";
import {
  QUOTA_EXCEEDED_ERROR_CODE,
  quotaExceededResponse,
  storageUnavailableResponse,
  StorageWriteRefusedError,
} from "../../../../src/federation/storage-quota";
import { getChildLogger, } from "../../../../src/logger";
import {
  badRequestResponse,
  conflictResponse,
  forbiddenResponse,
  HttpStatus,
  internalErrorResponse,
  jsonCreated,
  jsonNoContent,
  jsonPaginated,
  jsonResponse,
  notFoundResponse,
  notOwnerResponse,
  parsePaginationParams,
  withUserAuth,
} from "../../../../src/routes/http-utils";
import { jsonStringifyOr, } from "../../../../src/utils";
import { safeFromUint8Array, } from "../../../../src/utils/safe-buffer";
import { resolveEffectiveNaming, } from "./download-resolution";
import { isEncryptedAsset, } from "./encryption";
import { authOf, findMattedDerivative, } from "./matting-routes";
import {
  handleServeCompressed,
  resolveAsset,
  signedUrlAuth,
} from "./serve-handlers";
import { handleDownload, handleServeRaw, } from "./serve-raw";
import {
  createAsset,
  deleteAsset,
  deleteAssetLink,
  detectAssetType,
  findSimilarAssets,
  getAssetLinks,
  getAssetShares,
  getAssetTransform,
  getOwnedAsset,
  linkAsset,
  listAssets,
  mimeFromBytes,
  mimeFromExtension,
  resolveAssetTransform,
  shareAsset,
  ShareTargetNotFoundError,
  unshareAsset,
  updateAssetMetadata,
  updateAssetVisibility,
  upsertAssetTransform,
  validateFileSize,
  validateMimeType,
} from "./service";
import type { AssetRecord, } from "./service";
import { LinkTargetNotFoundError, } from "./service/links";
import type { TransformValues, } from "./service/transforms";
import { InvalidTransformError, } from "./service/transforms";
import type { CreateAssetResult, } from "./service/types";
import { assetSigningEpoch, isSignedUrlAction, resolveSignedUrlSecret, signAssetUrl, } from "./signed-url";

/**
 * Classify a transform-upsert failure. Validation failures keep their
 * message; anything else is a server invariant the caller cannot fix —
 * sanitized 500, internals logged. Split out of the PUT handler so the
 * unexpected path (and its no-leak contract) is unit-testable.
 * @param err - Thrown value from the transform upsert
 * @returns a 400 carrying the validation message, or a sanitized 500 for anything unexpected
 */
export function transformErrorResponse(err: unknown,): Response {
  if (err instanceof InvalidTransformError) { return badRequestResponse(err.message,); }
  // getChildLogger is memoised per name — no per-statement .child() construction.
  getChildLogger("assets.controller",)?.error(
    "Asset transform upsert failed",
    err instanceof Error ? err : new Error(String(err,),),
  );

  return internalErrorResponse("Transform could not be saved",);
}

/** Upload options for asset upload handlers (e.g. voice-notes); asset routes are mounted via assetRoutes() in src/routes/v1/content-surface.ts (no POST /api/assets upload handler in this controller). */
export interface UploadOpts {
  request: Request;
  userId: string;
  database: Kysely<DB>;
  uploadDir: string;
  maxFileSize: number;
  /** Chat ID for encryption context (optional — public storage when omitted). */
  chatId?: string;
  /** App config for encryption settings. */
  config?: Config;
}

/**
 * Load an asset and require the caller to be its owner.
 * Returns the asset on success, or a Response on failure.
 * @param database
 * @param assetId
 * @param userId
 * @returns void
 */
export async function requireAssetOwner(
  database: Kysely<DB>,
  assetId: string,
  userId: string,
): Promise<AssetRecord | Response> {
  // "Missing" and "not yours" must be indistinguishable, or the differing
  // message is itself an existence oracle on arbitrary asset ids. Same shape
  // both ways, matching the guard in routes/asset-tags/helpers.ts.
  const asset = await getOwnedAsset(database, assetId, userId,);
  if (!asset) { return notOwnerResponse("Asset",); }
  return asset;
}

/** Query bounds for the asset similarity endpoint. */
const SimilarAssetsQuery = t.Object({
  maxDistance: t.Optional(t.Integer({ minimum: 0, maximum: 64, },),),
  limit: t.Optional(t.Integer({ minimum: 1, maximum: 100, },),),
},);

/**
 * @param {{ database: Kysely<DB>; config: Config }} { database, config, }
 * @param {unknown} prefix
 * @throws {Error}
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { assets: { get: { body: unknown; params: {}; query: unknown; headers: unknown; response: { ...; }; }; }; }; } & ... ...}
 */
export function assetRoutes({ database, config, }: { database: Kysely<DB>; config: Config }, prefix = "/api",) {
  return (
    new Elysia({ name: "assets", },)
      .guard({
        beforeHandle: () => {
          if (!config.assets.enabled) {
            return notFoundResponse("Asset system is disabled",);
          }
        },
      },)
      // ── Collection routes ─────────────────────────────
      .get(`${prefix}/assets`, async (ctx,) => {
        const searchParams = new URL(ctx.request.url,).searchParams;
        const pagination = parsePaginationParams(
          { page: searchParams.get("page",), size: searchParams.get("pageSize",), },
          { defaultPageSize: 50, maxPageSize: 200, },
        );

        if (pagination instanceof Response) { return pagination; }
        const { page, pageSize, } = pagination;
        const entityType = searchParams.get("entity_type",) ?? undefined;
        const entityId = searchParams.get("entity_id",) ?? undefined;
        const label = searchParams.get("label",) ?? undefined;
        const { userId, userRole, } = authOf(ctx,);

        const result = await listAssets(database, {
          page,
          pageSize,
          entityType: entityType as AssetLinkEntity,
          entityId,
          label,
          actorId: userId,
          actorRole: userRole,
        },);

        return jsonPaginated({ data: result.data, total: result.total, page, pageSize, },);
      },)
      // Asset collection/detail/patch/link/share/tag/transform routes are mounted via assetRoutes() in src/routes/v1/content-surface.ts.
      // No POST /api/assets upload handler in this controller (uploads go through handleUpload/voice-notes flows).
      // ── Single asset routes ──────────────────────────
      .get(`${prefix}/assets/:id`, async (ctx,) => {
        const { userId, userRole, } = authOf(ctx,);
        const resolved = await resolveAsset(database, ctx.params.id, userId, userRole,);
        if (resolved instanceof Response) { return resolved; }
        // Surface the matted cut-out id when one exists so renderers can opt
        // in (e.g. VN sprite stage); opaque serving paths are unchanged.
        const matted = resolved.asset.alpha_status === AssetAlphaStatus.Matted
          ? await findMattedDerivative(database, resolved.asset.id,)
          : null;

        return jsonResponse({
          ...resolved.asset,
          matted_asset_id: matted?.asset_id ?? null,
        },);
      },)
      // ── Similar assets ──────────────────────────────
      // Owner-scoped: the source asset owner bounds the search, and a
      // non-owner gets the same 404 as a missing asset (no existence leak).
      .get(`${prefix}/assets/:id/similar`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const owned = await requireAssetOwner(database, ctx.params.id, userId,);
          if (owned instanceof Response) { return owned; }
          const { maxDistance, limit, } = ctx.query as { maxDistance?: number; limit?: number };
          return jsonResponse(
            await findSimilarAssets(database, owned.id, { maxDistance, limit, },),
          );
        },), {
        params: t.Object({ id: t.String(), },),
        query: SimilarAssetsQuery,
        error({ code, },) {
          // Caller input, not a protocol error: query-schema violations answer
          // 400 here (the app-global handler defaults to 422).
          if (code === "VALIDATION") { return badRequestResponse("Invalid query parameters",); }
        },
      },)
      .patch(`${prefix}/assets/:id`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const body = ctx.body as { visibility?: string; alt_text?: string; license?: string; attribution?: string };
          if (body.visibility) {
            if (
              ![AssetVisibility.Private, AssetVisibility.Shared, AssetVisibility.Public,].includes(
                body.visibility as AssetVisibility,
              )
            ) {
              return badRequestResponse("Invalid visibility. Must be private, shared, or public",);
            }
            const updatedVis = await updateAssetVisibility({
              database,
              assetId: ctx.params.id,
              visibility: body.visibility as AssetVisibility,
              actorId: userId,
            },);
            if (!updatedVis) { return notOwnerResponse("Asset",); }
          }
          const updatedMeta = await updateAssetMetadata({
            database,
            assetId: ctx.params.id,
            actorId: userId,
            alt_text: body.alt_text,
            license: body.license,
            attribution: body.attribution,
          },);
          if (body.alt_text !== undefined || body.license !== undefined || body.attribution !== undefined) {
            if (!updatedMeta) { return notOwnerResponse("Asset",); }
          }
          return jsonResponse({ id: ctx.params.id, ok: true, },);
        },),)
      .delete(`${prefix}/assets/:id`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const owned = await requireAssetOwner(database, ctx.params.id, userId,);
          if (owned instanceof Response) { return owned; }

          const deleted = await deleteAsset({
            database,
            assetId: ctx.params.id,
            uploadDir: config.assets.uploadDir,
          },);

          if (!deleted) {
            return notFoundResponse("Asset not found",);
          }

          return jsonNoContent();
        },),)
      // -- Transform routes (face-anchor / framing metadata) ----
      .get(`${prefix}/assets/:id/transform`, async (ctx,) => {
        const searchParams = new URL(ctx.request.url,).searchParams;
        const context = searchParams.get("context",) ?? TransformContext.Default;
        if (!(Object.values(TransformContext,) as string[]).includes(context,)) {
          return badRequestResponse("Invalid context",);
        }

        const { userId, userRole, } = authOf(ctx,);
        const resolved = await resolveAsset(
          database,
          ctx.params.id,
          userId,
          userRole,
        );

        if (resolved instanceof Response) { return resolved; }
        // `explicit=1` skips the default-row fallback: render paths use it so an
        // unedited asset keeps the browser's own centering instead of the seed.
        const explicitOnly = searchParams.get("explicit",) === "1";
        const transform = explicitOnly
          ? await getAssetTransform(database, ctx.params.id, context as TransformContext,)
          : await resolveAssetTransform(database, ctx.params.id, context as TransformContext,);
        if (!transform) { return notFoundResponse("No transform for this context",); }
        return jsonResponse(transform,);
      },)
      .put(`${prefix}/assets/:id/transform`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const owned = await requireAssetOwner(database, ctx.params.id, userId,);
          if (owned instanceof Response) { return owned; }
          const { context: rawContext, ...values } = ctx.body as TransformValues & { context?: string };
          const unknownKeys = Object.keys(values,).filter((key,) =>
            !["cropX", "cropY", "cropW", "cropH", "zoom", "rotation", "focalPointX", "focalPointY",].includes(key,)
          );

          if (unknownKeys.length > 0) {
            return badRequestResponse(`Unknown transform keys: ${unknownKeys.join(", ",)}`,);
          }

          const context = rawContext ?? TransformContext.Default;
          if (!(Object.values(TransformContext,) as string[]).includes(context,)) {
            return badRequestResponse("Invalid context",);
          }

          try {
            const row = await upsertAssetTransform(database, ctx.params.id, context as TransformContext, values,);
            return jsonResponse(row,);
          } catch (err) {
            return transformErrorResponse(err,);
          }
        },),)
      // ── File serving routes ──────────────────────────
      .get(`${prefix}/assets/:id/raw`, async (ctx,) => {
        const searchParams = new URL(ctx.request.url,).searchParams;
        const chatId = searchParams.get("chatId",) ?? undefined;
        const { userId, userRole, } = authOf(ctx,);
        return handleServeRaw({
          database,
          assetId: ctx.params.id,
          uploadDir: config.assets.uploadDir,
          actorId: userId,
          actorRole: userRole,
          chatId,
          ...signedUrlAuth(searchParams, "raw", config,),
        },);
      },)
      .get(`${prefix}/assets/:id/download`, async (ctx,) => {
        const searchParams = new URL(ctx.request.url,).searchParams;
        const chatId = searchParams.get("chatId",) ?? undefined;
        const { userId, userRole, } = authOf(ctx,);
        return handleDownload({
          database,
          assetId: ctx.params.id,
          uploadDir: config.assets.uploadDir,
          actorId: userId,
          actorRole: userRole,
          chatId,
          naming: await resolveEffectiveNaming({
            database,
            config,
            userId,
            override: searchParams.get("naming",),
          },),
          ...signedUrlAuth(searchParams, "download", config,),
        },);
      },)
      .get(`${prefix}/assets/:id/thumb`, async (ctx,) => {
        const searchParams = new URL(ctx.request.url,).searchParams;
        const { userId, userRole, } = authOf(ctx,);
        return handleServeCompressed({
          database,
          assetId: ctx.params.id,
          uploadDir: config.assets.uploadDir,
          variant: "thumb",
          actorId: userId,
          actorRole: userRole,
          ...signedUrlAuth(searchParams, "thumb", config,),
        },);
      },)
      .get(`${prefix}/assets/:id/compressed`, async (ctx,) => {
        const searchParams = new URL(ctx.request.url,).searchParams;
        const { userId, userRole, } = authOf(ctx,);
        return handleServeCompressed({
          database,
          assetId: ctx.params.id,
          uploadDir: config.assets.uploadDir,
          variant: "compressed",
          actorId: userId,
          actorRole: userRole,
          ...signedUrlAuth(searchParams, "compressed", config,),
        },);
      },)
      // ── Signed URLs ──────────────────────────────────
      // Mint a time-limited HMAC URL for a serve action. Gates on the same
      // access check as serving; the token then authorizes session-less
      // fetching (e.g. <img src>) until expiry.
      .post(`${prefix}/assets/:id/signed-url/:action`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          // Owner-only: a readable-but-not-owned asset is not enough to mint
          // a session-less token (the token skips the visibility check until
          // expiry). Admins serve directly through the session path instead.
          const owned = await requireAssetOwner(database, ctx.params.id, userId,);
          if (owned instanceof Response) { return owned; }
          if (isEncryptedAsset(owned,)) {
            return badRequestResponse("Signed URLs are not supported for encrypted assets",);
          }

          const actionParam = ctx.params.action;
          if (!isSignedUrlAction(actionParam,)) {
            return badRequestResponse("Invalid signed-URL action",);
          }

          const secret = resolveSignedUrlSecret(config.assets.signedUrlSecret, config.auth.jwtSecret,);
          if (!secret) {
            return forbiddenResponse("Signed URLs are not configured",);
          }

          const expiresInSeconds = config.assets.signedUrlExpirySeconds ?? 900;
          const shares = await getAssetShares(database, ctx.params.id,);
          const epoch = assetSigningEpoch(owned, shares.map((share,) => share.id),);
          const signed = await signAssetUrl({
            secret,
            assetId: ctx.params.id,
            ownerId: owned.owner_id,
            action: actionParam,
            expiresInSeconds,
            epoch,
          },);

          const url =
            `${prefix}/assets/${ctx.params.id}/${actionParam}?expires=${signed.expiresAt}&sig=${signed.token}`;

          return jsonResponse({ url, token: signed.token, expiresAt: signed.expiresAt, action: actionParam, },);
        },),)
      // ── Links sub-routes ─────────────────────────────
      .get(`${prefix}/assets/:id/links`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          // getAssetLinks keys on asset_id alone, so ownership is enforced here.
          const owned = await requireAssetOwner(database, ctx.params.id, userId,);
          if (owned instanceof Response) { return owned; }

          const links = await getAssetLinks(database, ctx.params.id,);
          return jsonResponse(links,);
        },),)
      .post(`${prefix}/assets/:id/links`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const owned = await requireAssetOwner(database, ctx.params.id, userId,);
          if (owned instanceof Response) { return owned; }

          const body = ctx.body as Partial<{ entityType: AssetLinkEntity; entityId: string; label?: unknown }>;
          if (
            !body?.entityType ||
            !Object.values(AssetLinkEntity,).includes(body.entityType,) ||
            typeof body.entityId !== "string" ||
            body.entityId.length === 0
          ) {
            return badRequestResponse("entityType and entityId are required",);
          }
          let label: string | undefined;
          if (body.label !== undefined) {
            if (typeof body.label !== "string") {
              return badRequestResponse("label must be a string",);
            }
            const trimmed = body.label.trim();
            if (trimmed.length > 200) {
              return badRequestResponse("label must be at most 200 characters",);
            }
            label = trimmed.length === 0 ? undefined : trimmed;
          }

          try {
            await linkAsset({
              database,
              assetId: ctx.params.id,
              link: { entityType: body.entityType, entityId: body.entityId, label, },
            },);
          } catch (err) {
            // The target entity does not exist (FK violation from asset_links).
            if (err instanceof LinkTargetNotFoundError) { return badRequestResponse(err.message,); }
            throw err;
          }

          return jsonCreated({ id: ctx.params.id, },);
        },),)
      .delete(`${prefix}/assets/:id/links/:linkId`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const owned = await requireAssetOwner(database, ctx.params.id, userId,);
          if (owned instanceof Response) { return owned; }

          // :linkId is the linked entity's id; both the asset id and the link
          // id must match. Unknown ids are a 404, never a silent success.
          try {
            const deleted = await deleteAssetLink({
              database,
              assetId: ctx.params.id,
              linkId: ctx.params.linkId,
            },);

            if (!deleted) {
              return notFoundResponse("Link not found",);
            }

            return jsonNoContent();
          } catch (err) {
            // deleteAssetLink throws when the (asset_id, entity_id) pair
            // matches more than one row across entity_types; the route lacks
            // an entity_type path segment to disambiguate, so refuse with
            // 409 instead of silently dropping unrelated links.
            if (err instanceof Error && err.message.startsWith("Ambiguous link delete:",)) {
              return conflictResponse(err.message,);
            }

            throw err;
          }
        },),)
      .post(`${prefix}/assets/:id/share`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const body = ctx.body as { actor_id?: string };
          const actorId = typeof body.actor_id === "string" ? body.actor_id.trim() : "";
          if (!actorId) {
            return badRequestResponse("actor_id is required",);
          }

          let share;
          try {
            share = await shareAsset({
              database,
              assetId: ctx.params.id,
              sharedWithId: actorId,
              sharedById: userId,
            },);
          } catch (err) {
            if (err instanceof ShareTargetNotFoundError) {
              return badRequestResponse("actor_id is invalid",);
            }
            throw err;
          }

          if (!share) {
            return notOwnerResponse("Asset",);
          }

          return jsonCreated(share,);
        },),)
      .delete(`${prefix}/assets/:id/share`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const owned = await requireAssetOwner(database, ctx.params.id, userId,);
          if (owned instanceof Response) { return owned; }

          const body = ctx.body as { actor_id?: string };
          const actorId = typeof body.actor_id === "string" ? body.actor_id.trim() : "";
          if (!actorId) {
            return badRequestResponse("actor_id is required",);
          }

          await unshareAsset({ database, assetId: ctx.params.id, sharedWithId: actorId, },);
          return jsonNoContent();
        },),)
      .get(`${prefix}/assets/:id/shares`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          // getAssetShares keys on asset_id alone, so ownership is enforced here.
          const owned = await requireAssetOwner(database, ctx.params.id, userId,);
          if (owned instanceof Response) { return owned; }

          const shares = await getAssetShares(database, ctx.params.id,);
          return jsonResponse(shares,);
        },),)
  );
}

/**
 * @param {UploadOpts} {
  request,
  userId,
  database,
  uploadDir,
  maxFileSize,
  chatId,
  config,
}
 * @returns {Promise<Response>}
 */
export async function handleUpload({
  request,
  userId,
  database,
  uploadDir,
  maxFileSize,
  chatId,
  config,
}: UploadOpts,): Promise<Response> {
  const contentType = request.headers.get("content-type",) ?? "";

  if (!contentType.includes("multipart/form-data",)) {
    return badRequestResponse("Expected multipart/form-data",);
  }

  let formData;
  try {
    formData = await request.formData();
  } catch (error) {
    getChildLogger("assets.controller",)?.error(
      "Failed to parse multipart form data",
      error instanceof Error ? error : new Error(String(error,),),
    );

    return badRequestResponse("Failed to parse multipart form data",);
  }

  const file = formData.get("file",);
  if (!file || !(file instanceof File)) {
    return badRequestResponse("file field is required",);
  }

  // Reject on the parsed File size BEFORE reading the bytes: arrayBuffer()
  // allocates the whole upload, so an oversized body would be copied into
  // memory only to be thrown away.
  const sizeError = validateFileSize(file.size, maxFileSize,);
  if (sizeError) { return badRequestResponse(sizeError,); }

  const bufferResult = safeFromUint8Array(new Uint8Array(await file.arrayBuffer(),),);
  if (!bufferResult.ok) { return badRequestResponse(bufferResult.error.message,); }
  const buffer = bufferResult.buffer;

  // Magic bytes win; a declared type is second; the name is the last resort.
  // A spoofed declaration or name cannot beat the bytes (SVG stays blocked).
  const mimeType = mimeFromBytes(buffer,) ??
    (file.type && file.type !== "application/octet-stream" ? file.type : mimeFromExtension(file.name,));
  const mimeError = validateMimeType(mimeType,);
  if (mimeError) { return badRequestResponse(mimeError,); }

  const altText = (formData.get("alt_text",) as string) ?? undefined;

  // Wire encryption context when chatId is provided
  // Fail CLOSED: a chat-scoped upload that cannot be encrypted is refused,
  // never stored in the clear. The branch version checks the encryption
  // config explicitly, then the SMK, then the derive.
  let chatKey: ChatKey | null = null;
  const pipelineConfig = config?.encryption
    ? {
      threshold: config.encryption.compressThreshold,
      algorithm: config.encryption.compressAlgorithm,
    }
    : undefined;

  if (chatId) {
    if (!config?.encryption?.serverEncryptionKey) {
      getChildLogger("assets.controller",)?.error(
        "Chat upload requested but serverEncryptionKey is missing; refusing to store the upload unencrypted",
        new Error("missing serverEncryptionKey",),
      );
      return internalErrorResponse("Could not encrypt the upload for this chat",);
    }
    const smk = getSmk();
    if (!smk) {
      getChildLogger("assets.controller",)?.error(
        "Chat upload requested but SMK is unavailable; refusing to store the upload unencrypted",
        new Error("SMK unavailable",),
      );
      return internalErrorResponse("Could not encrypt the upload for this chat",);
    }
    try {
      chatKey = await deriveChatKeyForChat(database, chatId, smk,);
    } catch (error) {
      getChildLogger("assets.controller",)?.error(
        "Chat key derivation failed; refusing to store the upload unencrypted",
        error instanceof Error ? error : new Error(String(error,),),
      );
      return internalErrorResponse("Could not encrypt the upload for this chat",);
    }
  }

  let created: CreateAssetResult;
  try {
    created = await createAsset({
      database,
      input: {
        ownerId: userId,
        filename: file.name,
        mimeType,
        assetType: detectAssetType(mimeType,),
        sizeBytes: buffer.length,
        buffer,
        altText,
        encryptionTier: chatKey ? "standard" : "public",
        chatKey,
        keyId: chatKey?.keyId ?? null,
        pipelineConfig,
      },
      uploadDir,
      perceptualHash: config?.assets?.perceptualHash === true,
    },);
  } catch (error: unknown) {
    // The storage gate is the one upload refusal with an HTTP contract: 429
    // over the hard quota, 507 when the asset root is unreachable. Every
    // upload caller (assets route, voice notes) funnels through here, so the
    // mapping lives here too. Anything else is a real error and propagates.
    if (!(error instanceof StorageWriteRefusedError)) { throw error; }
    return error.errorCode === QUOTA_EXCEEDED_ERROR_CODE
      ? quotaExceededResponse(error,)
      : storageUnavailableResponse(error,);
  }
  const { asset, duplicate, } = created;

  const body = {
    id: asset.id,
    filename: asset.filename,
    mime_type: asset.mime_type,
    asset_type: asset.asset_type,
    size_bytes: asset.size_bytes,
    storage_backend: asset.storage_backend,
    alt_text: asset.alt_text,
    ...(duplicate && { duplicate: true, }),
  };

  if (duplicate) {
    return Response.json(body, {
      status: HttpStatus.OK,
      headers: {
        "Content-Type": "application/json",
        "HX-Trigger": jsonStringifyOr({ "asset:duplicate": { id: asset.id, filename: asset.filename, }, },),
      },
    },);
  }

  return Response.json(body, {
    status: HttpStatus.Created,
    headers: {
      "Content-Type": "application/json",
      "HX-Trigger": jsonStringifyOr({ "asset:uploaded": null, },),
    },
  },);
}
