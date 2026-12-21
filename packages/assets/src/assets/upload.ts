// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset upload handler.
 *
 * Split out of controller.ts (size gate): the multipart upload pipeline is a
 * cohesive unit used by the assets route and voice notes, independent of the
 * assetRoutes() HTTP surface.
 */
import type { Kysely, } from "kysely";
import type { Config, } from "../../../../src/config/schema";
import { deriveChatKeyForChat, getSmk, } from "../../../../src/crypto";
import type { ChatKey, } from "../../../../src/crypto/chat-keys";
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
  HttpStatus,
  internalErrorResponse,
} from "../../../../src/routes/http-utils";
import { jsonStringifyOr, } from "../../../../src/utils";
import { safeFromUint8Array, } from "../../../../src/utils/safe-buffer";
import {
  createAsset,
  detectAssetType,
  mimeFromBytes,
  mimeFromExtension,
  validateFileSize,
  validateMimeType,
} from "./service";
import type { CreateAssetResult, } from "./service/types";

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
