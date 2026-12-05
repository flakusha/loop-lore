// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/v1/generation/blender — one synchronous honkbox Blender run.
 * The typed job runs headless on honkbox; on success the GLB lands as a
 * model asset linked to the caller's chat/message. No local Blender bridge
 * fallback: a missing honkbox boundary is a hard failure.
 */

import type { Kysely, } from "kysely";
import type { AssetLinkInput, } from "../assets/service/types";
import { checkChatAccess, } from "../chat/service";
import { loadConfig, } from "../config/load";
import { getDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import {
  type BlenderJobRequest,
  HonkboxBlenderUnavailableError,
} from "../integrations/honkbox/blender";
import { HonkboxCapabilityUnavailableError, } from "../integrations/honkbox/provider";
import { forbiddenResponse, } from "../routes/http-utils";
import {
  dispatchHonkboxBlenderJob,
  honkboxBlenderTarget,
} from "./honkbox-blender-dispatch";

/** Blender submit passthrough plus the chat/message links the asset takes. */
interface BlenderGenBody {
  readonly manifest?: unknown;
  readonly input?: unknown;
  readonly stages?: unknown;
  readonly params?: BlenderJobRequest["params"];
  readonly engine?: unknown;
  readonly output?: unknown;
  readonly chatId?: string;
  readonly messageId?: string;
  readonly idempotencyKey?: unknown;
}

/**
 * @param body - Blender job fields plus optional chat/message link targets
 * @param database
 * @param userId
 * @param userRole
 * @returns the persisted model asset, or a status-coded refusal
 */
export async function handleBlenderGeneration(
  body: unknown,
  database?: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const req = body as BlenderGenBody;

  if (!userId) {
    return Response.json({ error: "Authentication required", status: 401, }, { status: 401, },);
  }

  const db = database ?? getDatabase();

  // Authorization: same IDOR-write bar as the image route — a linked chat
  // must be visible to the caller before generation attaches an asset to it.
  let resolvedChatId = req.chatId;
  if (req.messageId) {
    const msg = await db.selectFrom("messages",).select("chat_id",).where("id", "=", req.messageId,).executeTakeFirst();
    if (!msg) { return Response.json({ error: "Message not found", status: 404, }, { status: 404, },); }
    if (resolvedChatId && msg.chat_id !== resolvedChatId) {
      return Response.json({ error: "Message does not belong to chat", status: 400, }, { status: 400, },);
    }

    resolvedChatId = resolvedChatId ?? msg.chat_id;
  }

  if (resolvedChatId) {
    const access = await checkChatAccess(db, resolvedChatId, userId, userRole,);
    if (!access.ok) { return forbiddenResponse(); }
  }

  if (
    req.idempotencyKey !== undefined &&
    (typeof req.idempotencyKey !== "string" ||
      req.idempotencyKey.length === 0 ||
      req.idempotencyKey.length > 128)
  ) {
    return Response.json(
      { error: "idempotencyKey must be a 1..128 character string", status: 400, },
      { status: 400, },
    );
  }

  const config = loadConfig();
  const target = await honkboxBlenderTarget({ config, database: db, },);
  if (!target) {
    return Response.json(
      {
        error: "No Blender generation provider configured. Set the honkbox provider in your config file.",
        status: 501,
      },
      { status: 501, },
    );
  }

  const links: AssetLinkInput[] = [
    ...(req.messageId
      ? [{ entityType: "message" as const, entityId: req.messageId, label: "generated", },]
      : []),
    ...(resolvedChatId
      ? [{ entityType: "chat" as const, entityId: resolvedChatId, label: "generated", },]
      : []),
  ];

  let dispatched;
  try {
    dispatched = await dispatchHonkboxBlenderJob({
      ...target,
      request: {
        manifest: req.manifest,
        input: req.input,
        stages: req.stages,
        ...(req.params === undefined ? {} : { params: req.params, }),
        engine: req.engine,
        output: req.output,
      } as BlenderJobRequest,
      database: db,
      uploadDir: config.assets.uploadDir,
      ownerId: userId,
      links,
      ...(req.idempotencyKey === undefined ? {} : { idempotencyKey: req.idempotencyKey as string, }),
    },);
  } catch (error) {
    // A malformed Blender request is the caller's fault; a capability that
    // vanished between the target check and dispatch is 501 for this target;
    // a genuine transport/probe failure is the provider's (502).
    if (error instanceof HonkboxBlenderUnavailableError) {
      return Response.json({ error: error.message, status: 400, }, { status: 400, },);
    }

    if (error instanceof HonkboxCapabilityUnavailableError) {
      return Response.json({ error: error.message, status: 501, }, { status: 501, },);
    }

    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error,);
    return Response.json({ error: detail, status: 502, }, { status: 502, },);
  }

  if (!dispatched.ok) {
    const status = dispatched.reason === "cancelled" ? 409 : 502;
    return Response.json({ error: dispatched.detail, status, }, { status, },);
  }

  return Response.json({
    data: {
      id: dispatched.asset.id,
      url: `/api/v1/assets/${dispatched.asset.id}/raw`,
      filename: dispatched.asset.filename,
      mimeType: dispatched.asset.mime_type,
      artifactId: dispatched.artifactId,
      sizeBytes: dispatched.sizeBytes,
    },
  },);
}
