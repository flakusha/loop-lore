// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Image caption generation route handler.
 *
 * Resolves the configured `captioning` model role (DB override → config →
 * default provider) and calls it with BYO apiKey parity, mirroring the shared
 * AUX resolution path. The explicit `captioning` role takes precedence; absent
 * an explicit captioning assignment it falls back to an explicitly configured
 * `main` model (the typical multimodal-capable choice), then the default
 * provider so captioning remains available in minimal setups.
 *
 * Ownership: only assets owned by the calling user are captioned; foreign or
 * unknown asset ids yield empty captions instead of leaking or overwriting.
 */
import type { Kysely, } from "kysely";
import { resolveModelCapabilities, } from "../admin/model-capabilities";
import { resolveModelRole, } from "../admin/model-roles";
import type { AssetRecord, } from "../assets/service";
import { getAsset, getAssetData, } from "../assets/service";
import { checkChatAccess, } from "../chat/service";
import { loadConfig, } from "../config/load";
import type { Config, } from "../config/schema";
import type { ChatKey, } from "../crypto";
import { deriveChatKeyForChat, getSmk, } from "../crypto";
import { ModelRole, } from "../db/enums-core";
import { getDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import type { Logger, } from "../logger/index";
import { getLogger, } from "../logger/index";
import { resolveSystemPrompt, } from "../prompts";
import { forbiddenResponse, } from "../routes/http-utils";
import { chatPausedResponse, isChatPaused, } from "./chat-pause";
import type { GenerationMessage, } from "./gen-types-options";
import { isGenerationHeld, } from "./global-hold";
import { getProvider, resolveProvider, } from "./providers/registry";
import type { GenerateRequest, } from "./providers/types";

const MAX_CAPTION_BATCH = 5;
const MAX_CAPTION_LENGTH = 500;

/**
 * Resolve the vision-capable model role: explicit captioning assignment, else
 * an explicitly configured main model, else the generic default.
 * @param config - Loaded config.
 * @param db - Database handle.
 * @returns The resolved provider/model role.
 */
export async function resolveVisionRole(config: Config, db: Kysely<DB>,) {
  let role = await resolveModelRole(ModelRole.Captioning, config, db,);
  if (role.provider && role.model && role.source === "default") {
    const main = await resolveModelRole(ModelRole.Main, config, db,);
    if (main.provider && main.model && main.source !== "default") {
      role = main;
    }
  }

  return role;
}

interface CaptionBody {
  chatId?: string;
  messageId?: string;
  assetIds: string[];
}

/**
 * @param body
 * @param database
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleImageCaption(
  body: unknown,
  database?: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  const log = getLogger().child({ module: "generation/caption-route", },);
  const req = body as CaptionBody;

  if (!userId) {
    return Response.json({ error: "Authentication required", status: 401, }, { status: 401, },);
  }

  if (!req.assetIds || req.assetIds.length === 0) {
    return Response.json({ error: "Missing required field: assetIds", status: 400, }, { status: 400, },);
  }

  // Authorization: when scoped to a chat, only admin, creator, or a
  // participant may caption assets for it (BUG-generation-control-plane-routes-lack-authorization).
  const dbForAccess = database ?? getDatabase();
  if (req.chatId) {
    const access = await checkChatAccess(dbForAccess, req.chatId, userId, userRole,);
    if (!access.ok) { return forbiddenResponse(); }
  }

  // Global hold after chat authorization so a paused system never masks its
  // 403 refusals; before any aux-model work.
  if (await isGenerationHeld(dbForAccess,)) {
    return Response.json({ error: "Generation is paused by the operator - try again later", status: 409, }, {
      status: 409,
    },);
  }

  // Per-chat pause hold after auth so non-members keep the 403 (no pause
  // oracle) and before any aux-model work.
  if (req.chatId && await isChatPaused(dbForAccess, req.chatId,)) { return chatPausedResponse(); }

  const config = loadConfig();
  const db = getDatabase();

  // Captioning model precedence: explicit captioning role → explicit main role → default.
  // Captioning takes precedence when configured (multimodal-capable intent). When no
  // explicit captioning assignment exists, fall back to an explicitly configured main
  // model (the typical multimodal-capable choice) before the generic default provider.
  const role = await resolveVisionRole(config, db,);

  if (!role.provider || !role.model) {
    return Response.json({ error: "No captioning model configured", status: 503, }, { status: 503, },);
  }

  // BYO apiKey parity: user key → server default.
  let apiKey: string | undefined;
  try {
    const resolved = await resolveProvider({
      provider: role.provider,
      model: role.model,
      userId,
      config,
      db,
    },);

    apiKey = resolved.resolvedApiKey;
  } catch (error) {
    log.debug("BYO key resolution failed; falling back to provider key", { error, },);
  }

  const provider = getProvider(role.provider,);
  if (!provider) {
    return Response.json({ error: "Captioning provider unavailable", status: 503, }, { status: 503, },);
  }

  // Vision gate: skip the attachment only when the model is registered with vision
  // explicitly disabled; unknown capabilities (never scanned) still get image bytes —
  // the captioning role is meant for a multimodal model.
  const caps = await resolveModelCapabilities(db, role.provider, role.model,);
  const supportsVision = caps === null || caps.supportsVision;

  const captions: { assetId: string; caption: string }[] = [];

  for (const assetId of req.assetIds.slice(0, MAX_CAPTION_BATCH,)) {
    const asset = await getAsset(db, assetId,);
    if (!asset) {
      captions.push({ assetId, caption: "", },);
      continue;
    }

    // Foreign assets are treated as not found — never read or overwrite them.
    if (asset.owner_id !== userId) {
      captions.push({ assetId, caption: "", },);
      continue;
    }

    const images = supportsVision
      ? await readCaptionImages({
        db,
        asset,
        uploadDir: config.assets.uploadDir,
        chatId: req.chatId,
        log,
      },)
      : undefined;

    const systemPrompt = resolveSystemPrompt(config.templates?.llm, "caption",);

    const userPrompt =
      `Describe this image briefly for accessibility purposes. The image filename is "${asset.filename}".`;

    try {
      const userMessage: GenerationMessage = { role: "user", content: userPrompt, };
      if (images) { userMessage.images = images; }

      const genReq: GenerateRequest = {
        model: role.model,
        messages: [
          { role: "system", content: systemPrompt, },
          userMessage,
        ],
        params: { maxTokens: 128, temperature: 0.3, },
      };

      const result = await provider.complete({ ...genReq, apiKey, },);
      const caption = result.content.replaceAll(/^["']|["']$/g, "",).trim().replaceAll(/<[^>]*>/g, "",).slice(
        0,
        MAX_CAPTION_LENGTH,
      );

      await db.updateTable("assets",).set({ alt_text: caption, },).where("id", "=", assetId,).execute();

      captions.push({ assetId, caption, },);
    } catch (error) {
      log.warn("caption generation failed", { assetId, error, },);
      captions.push({ assetId, caption: "", },);
    }
  }

  return Response.json({ data: captions, },);
}

/**
 * Read image bytes for a vision caption request via the asset reader (resolves
 * the storage path + decrypts chat-encrypted assets), packaged as a message
 * attachment. Returns undefined when the asset cannot be read or decrypted
 * (e.g. encrypted asset without chat context) so captioning degrades to
 * text-only instead of failing.
 * @param opts
 * @param opts.db
 * @param opts.asset
 * @param opts.uploadDir
 * @param opts.chatId
 * @param opts.log
 */
export async function readCaptionImages({
  db,
  asset,
  uploadDir,
  chatId,
  log,
}: {
  db: Kysely<DB>;
  asset: AssetRecord;
  uploadDir: string;
  chatId?: string;
  log: Logger;
},): Promise<GenerationMessage["images"]> {
  try {
    let chatKey: ChatKey | undefined;
    if (asset.encryption_tier !== "public" && asset.encrypted_key_id && chatId) {
      const smk = getSmk();
      if (smk) { chatKey = await deriveChatKeyForChat(db, chatId, smk,); }
    }

    const bytes = await getAssetData(db, asset.id, uploadDir, chatKey,);
    if (!bytes) { return undefined; }

    return [{ mediaType: asset.mime_type, base64: bytes.toString("base64",), },];
  } catch (error) {
    log.debug("caption image bytes unavailable; captioning text-only", { assetId: asset.id, error, },);
    return undefined;
  }
}
