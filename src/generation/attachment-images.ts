// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * History image attachments — map chat message image attachments into the
 * provider inline `images` contract.
 *
 * Message rows carry attachment refs (`messages.attachments` JSON + asset
 * links), but the provider vision contract (`GenerationMessage.images`,
 * serialized by openai-compatible/anthropic/ollama-native) was previously
 * populated only by the caption route and img2img. This module runs after
 * prompt assembly (build-prompt.ts) and, per DB-backed history message,
 * loads owned+visible image attachment bytes into `images`.
 *
 * Fail-closed rules: non-image mimes are skipped silently; assets that are
 * missing, unreadable, encrypted without a derivable chat key, or not visible
 * to the requesting user are skipped with a debug log — never thrown, so a
 * bad attachment cannot break the whole turn.
 */
import type { Kysely, } from "kysely";
import { resolveModelCapabilities, } from "../admin/model-capabilities";
import { getAssetData, } from "../assets/service";
import type { ChatKey, } from "../crypto";
import { deriveChatKeyForChat, getSmk, } from "../crypto";
import type { DB, } from "../db/schema";
import { getChildLogger, } from "../logger";
import { jsonParseOr, } from "../utils";
import type { GenerationMessage, } from "./gen-types-options";
import { MAX_PROMPT_TOTAL_CHARS, } from "./generate-route/prompt-limits";

/**
 * Hard per-turn cap: only the most recent `MAX_VISION_HISTORY_MESSAGES`
 * history messages that carry image attachments get inline images. Older
 * image messages degrade to their text content.
 */
export const MAX_VISION_HISTORY_MESSAGES = 4;

/** A chat-message attachment ref as stored in `messages.attachments` JSON. */
interface StoredAttachment {
  assetId?: unknown;
  order?: unknown;
}

/** Injectable byte loader — production resolves storage paths + decryption; tests inject memory. */
export type AssetByteLoader = (
  assetId: string,
  chatKey?: ChatKey,
) => Promise<Buffer | null>;

export interface AttachHistoryImagesOpts {
  database: Kysely<DB>;
  /** Assembled history, chronological order (as returned by buildPrompt). */
  messages: GenerationMessage[];
  chatId: string;
  /** Assets upload dir (`cfg.assets.uploadDir`) for the default loader. */
  uploadDir: string;
  /** Resolved `model_capabilities.supports_vision` for the target model. */
  supportsVision: boolean;
  /** Requesting user — private assets are visible only to their owner. */
  userId?: string;
  /** Byte loader override (tests); default reads via `getAssetData`. */
  loadAssetBytes?: AssetByteLoader;
}

/**
 * Resolve whether the target model supports vision. Missing or unreadable
 * capability rows fail closed (no images).
 * @param database
 * @param providerId
 * @param modelId
 * @returns {Promise<boolean>}
 */
export async function resolveSupportsVision(
  database: Kysely<DB>,
  providerId: string,
  modelId: string,
): Promise<boolean> {
  try {
    const caps = await resolveModelCapabilities(database, providerId, modelId,);
    return caps?.supportsVision === true;
  } catch {
    return false;
  }
}

/** Fail-closed asset visibility: owner, or anything the owner chose to share. */
function isVisibleTo(
  asset: { owner_id: string; visibility: string },
  userId?: string,
): boolean {
  if (userId && asset.owner_id === userId) { return true; }
  return asset.visibility === "public" || asset.visibility === "shared";
}

/**
 * Attach inline images to the DB-backed history messages that carry visible
 * image attachments. Returns a new array; the input is never mutated.
 * @param opts
 * @returns {Promise<GenerationMessage[]>}
 */
export async function attachHistoryImages(
  opts: AttachHistoryImagesOpts,
): Promise<GenerationMessage[]> {
  const { database, messages, supportsVision, } = opts;
  if (!supportsVision || messages.length === 0) { return messages; }

  const log = getChildLogger("generation/attachment-images",);

  try {
    // Attachment refs keyed by message id, preserving the stored `order`.
    const messageIds = messages
      .map((m,) => m.id)
      .filter((id,): id is string => typeof id === "string" && id.length > 0);

    if (messageIds.length === 0) { return messages; }

    const rows = await database
      .selectFrom("messages",)
      .select(["id", "attachments",],)
      .where("id", "in", messageIds,)
      .execute();

    const attachmentRefs = new Map<string, { assetId: string; order: number }[]>();
    for (const row of rows) {
      if (!row.attachments) { continue; }
      const parsed = jsonParseOr<StoredAttachment[]>(row.attachments, [],);
      const refs = parsed
        .filter((a,) => typeof a?.assetId === "string" && (a.assetId as string).length > 0)
        .map((a, i,) => ({
          assetId: a.assetId as string,
          order: typeof a.order === "number" ? a.order : i,
        }))
        .sort((a, b,) => a.order - b.order);

      if (refs.length > 0) { attachmentRefs.set(row.id, refs,); }
    }

    if (attachmentRefs.size === 0) { return messages; }

    const assetIds = [
      ...new Set(
        [...attachmentRefs.values(),].flatMap((refs,) => refs.map((r,) => r.assetId)),
      ),
    ];

    const assets = await database
      .selectFrom("assets",)
      .select([
        "id",
        "owner_id",
        "mime_type",
        "visibility",
        "encryption_tier",
        "encrypted_key_id",
      ],)
      .where("id", "in", assetIds,)
      .execute();

    const assetById = new Map(assets.map((a,) => [a.id, a,] as const),);

    // Only image/* assets visible to the requesting user are candidates.
    const imageRefsByMessage = new Map<string, { assetId: string; order: number }[]>();
    for (const [messageId, refs,] of attachmentRefs) {
      const imageRefs = refs.filter((ref,) => {
        const asset = assetById.get(ref.assetId,);
        return asset !== undefined &&
          typeof asset.mime_type === "string" &&
          asset.mime_type.startsWith("image/",) &&
          isVisibleTo(asset, opts.userId,);
      },);

      if (imageRefs.length > 0) { imageRefsByMessage.set(messageId, imageRefs,); }
    }

    if (imageRefsByMessage.size === 0) { return messages; }

    // Count cap: the most recent N messages with image attachments win.
    const eligibleIds = new Set<string>();
    let picked = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      const id = messages[i]?.id;
      if (id === undefined || !imageRefsByMessage.has(id,)) { continue; }
      picked += 1;
      if (picked > MAX_VISION_HISTORY_MESSAGES) { break; }
      eligibleIds.add(id,);
    }

    // Prompt-limits budget: inline base64 counts toward the total-char cap.
    let totalChars = messages.reduce(
      (sum, m,) =>
        sum + m.content.length +
        (m.images ?? []).reduce((s, img,) => s + img.base64.length, 0,),
      0,
    );

    // Chat-scoped decryption: derive the key once, lazily, on the first
    // encrypted asset. A failed derivation leaves the key undefined, which
    // makes the loader throw per encrypted asset — caught and skipped below.
    let chatKey: ChatKey | undefined;
    let chatKeyResolved = false;
    const resolveChatKey = async (): Promise<ChatKey | undefined> => {
      if (!chatKeyResolved) {
        chatKeyResolved = true;
        try {
          const smk = getSmk();
          if (smk) { chatKey = await deriveChatKeyForChat(database, opts.chatId, smk,); }
        } catch {
          chatKey = undefined;
        }
      }

      return chatKey;
    };

    const defaultLoader: AssetByteLoader = (assetId: string, key?: ChatKey,) =>
      getAssetData(database, assetId, opts.uploadDir, key,);

    const loadBytes: AssetByteLoader = opts.loadAssetBytes ?? defaultLoader;

    const out: GenerationMessage[] = [];
    for (const message of messages) {
      const id = message.id;
      if (id === undefined || !eligibleIds.has(id,)) {
        out.push(message,);
        continue;
      }

      const images: { mediaType: string; base64: string }[] = [];
      for (const ref of imageRefsByMessage.get(id,) ?? []) {
        if (totalChars >= MAX_PROMPT_TOTAL_CHARS) { break; }
        const asset = assetById.get(ref.assetId,);
        if (!asset) { continue; }
        try {
          const key = asset.encryption_tier !== "public" && asset.encrypted_key_id
            ? await resolveChatKey()
            : undefined;

          const bytes = await loadBytes(ref.assetId, key,);
          if (!bytes) { continue; }
          const base64 = bytes.toString("base64",);
          if (totalChars + base64.length > MAX_PROMPT_TOTAL_CHARS) { break; }
          totalChars += base64.length;
          images.push({ mediaType: asset.mime_type, base64, },);
        } catch (error) {
          log?.debug("attachment image bytes unavailable; skipping", {
            messageId: id,
            assetId: ref.assetId,
            error: error instanceof Error ? error.message : String(error,),
          },);
        }
      }

      out.push(images.length > 0 ? { ...message, images, } : message,);
    }

    return out;
  } catch (error) {
    // Never break the turn over image enrichment.
    log?.debug("history image attachment enrichment failed; continuing text-only", {
      chatId: opts.chatId,
      error: error instanceof Error ? error.message : String(error,),
    },);

    return messages;
  }
}
