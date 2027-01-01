// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared prelude and asset-persist tail for the two audio generation
 * routes (ambient + prompt-driven). Each route keeps its own validation,
 * provider selection and response extras; auth, chat resolution,
 * cancel-discard registration and the create/link/respond tail are
 * identical and live here.
 */
import type { Kysely, } from "kysely";
import { createAsset, deleteAsset, linkAsset, } from "../assets/service";
import { getDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import { getChildLogger, } from "../logger";
import { uid, } from "../utils";
import { type DiscardOnCancelHandle, registerDiscardOnCancel, } from "./cancellation-actions/side-effects";
import { chatPausedResponse, isChatPaused, } from "./chat-pause";
import { isGenerationHeld, } from "./global-hold";
import {
  cancelledGenerationResponse,
  type GenerationChatLink,
  requireObjectBody,
  resolveGenerationChat,
} from "./route-guards";

const log = getChildLogger("audio-route",);

/** Max track length accepted per request (both audio routes). */
export const AUDIO_MAX_SECONDS = 300;

/** Authenticated, chat-resolved context both audio routes start from. */
export interface AudioRouteContext<T extends GenerationChatLink,> {
  req: T;
  db: Kysely<DB>;
  userId: string;
  resolvedChatId: string | undefined;
  discard: DiscardOnCancelHandle;
}

/**
 * 401 gate, database pick, chat-linkage resolution and cancel-discard
 * registration shared by the audio routes. A Response is a refusal to
 * return as-is.
 */
export async function beginAudioRoute<T extends GenerationChatLink,>(
  body: unknown,
  database: Kysely<DB> | undefined,
  userId: string | undefined,
  userRole: string | null | undefined,
): Promise<AudioRouteContext<T> | Response> {
  if (!userId) {
    return Response.json({ error: "Authentication required", status: 401, }, { status: 401, },);
  }

  const badBody = requireObjectBody(body,);
  if (badBody) { return badBody; }

  const req = body as T;
  const db = database ?? getDatabase();
  const resolvedChatId = await resolveGenerationChat(db, req, userId, userRole,);
  if (resolvedChatId instanceof Response) { return resolvedChatId; }

  // Global hold after chat-linkage authorization so a paused system never
  // masks its 403/404 refusals; before any provider work.
  if (await isGenerationHeld(db,)) {
    return Response.json({ error: "Generation is paused by the operator - try again later", status: 409, }, {
      status: 409,
    },);
  }

  // Per-chat pause hold after chat authorization (no pause oracle) and before
  // cancel registration or provider work.
  if (resolvedChatId && await isChatPaused(db, resolvedChatId,)) { return chatPausedResponse(); }

  const discard = registerDiscardOnCancel(resolvedChatId, "tts",);
  return { req, db, userId, resolvedChatId, discard, };
}

/** Everything the shared persist tail needs from a finished generation. */
export interface PersistGeneratedAudioOpts {
  db: Kysely<DB>;
  userId: string;
  uploadDir: string;
  /** Filename stem before `-<id8>.wav` ("ambient" or "audio"). */
  filenamePrefix: string;
  mimeType: string;
  buffer: Buffer;
  altText: string;
  /** Asset-link label for both the message and chat links. */
  label: string;
  messageId?: string;
  resolvedChatId?: string;
  discard: DiscardOnCancelHandle;
  /** Route-specific response fields after `mimeType` (seconds, provider, layers). */
  extra: Record<string, unknown>;
}

/**
 * Best-effort removal of an audio asset created for a request that will not
 * return it (post-create cancellation or a failed link). The original
 * refusal/error is what the caller reports, so cleanup never throws.
 */
async function discardAudioAsset(db: Kysely<DB>, uploadDir: string, assetId: string,): Promise<void> {
  try {
    await deleteAsset({ database: db, assetId, uploadDir, },);
  } catch (error) {
    log?.warn("audio asset cleanup failed", { assetId, error: String(error,), },);
  }
}

/**
 * Cancel checks, audio asset creation, message/chat linkage and the
 * shared response envelope. Callers pass their own filename stem,
 * alt text and response extras.
 */
export async function persistGeneratedAudio(opts: PersistGeneratedAudioOpts,): Promise<Response> {
  if (opts.discard.isDiscarded()) { return cancelledGenerationResponse(); }

  const assetId = uid();
  const filename = `${opts.filenamePrefix}-${assetId.slice(0, 8,)}.wav`;
  const { asset, } = await createAsset({
    database: opts.db,
    input: {
      ownerId: opts.userId,
      filename,
      mimeType: opts.mimeType,
      assetType: "audio",
      sizeBytes: opts.buffer.length,
      buffer: opts.buffer,
      altText: opts.altText,
      dedupe: false,
    },
    uploadDir: opts.uploadDir,
  },);

  if (opts.discard.isDiscarded()) {
    await discardAudioAsset(opts.db, opts.uploadDir, asset.id,);
    return cancelledGenerationResponse();
  }

  try {
    if (opts.messageId) {
      await linkAsset({
        database: opts.db,
        assetId: asset.id,
        link: { entityType: "message", entityId: opts.messageId, label: opts.label, },
      },);
    }

    if (opts.resolvedChatId) {
      await linkAsset({
        database: opts.db,
        assetId: asset.id,
        link: { entityType: "chat", entityId: opts.resolvedChatId, label: opts.label, },
      },);
    }
  } catch (error) {
    await discardAudioAsset(opts.db, opts.uploadDir, asset.id,);
    throw error;
  }

  return Response.json({
    data: {
      id: asset.id,
      url: `/api/v1/assets/${asset.id}/raw`,
      filename: asset.filename,
      mimeType: asset.mime_type,
      ...opts.extra,
    },
  },);
}
