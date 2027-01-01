// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG producer for `asset_text` documents (F5, Y-4 / RQ-2).
 *
 * Every asset create, update and delete path lives inside the assets package,
 * which cannot import the app-layer RAG pipeline. Instead of hooking a dozen
 * call sites this producer reconciles the asset table with the RAG store:
 * a missing document is ingested, a changed alt-text/filename re-ingests
 * (replacing chunks and vectors through the transactional ingest), and a
 * document whose asset vanished is deleted (chunks, vectors and FTS rows
 * cascade). The sweep is idempotent, so it also repairs any missed event.
 *
 * Scope follows the owning entity: the asset owner is always the user scope;
 * world/chat scopes are added only from an active `asset_links` row (a chat
 * link contributes its world too). Unlinked assets stay user-scoped.
 *
 * Documents keep the default `private` visibility: an asset being shared or
 * public must not widen who can retrieve its text. Failures never propagate -
 * a run reports counts and the next sweep retries.
 */
import { type Kysely, sql, type SqlBool, } from "kysely";
import type { DB, } from "../../db";
import { AssetLinkEntity, } from "../../db/enums-content";
import { getLogger, } from "../../logger";
import { ingestRagDocument, } from "./ingest";
import type { EmbedFn, RagDocumentInput, RagScope, } from "./types";

/** Source kind for asset-derived documents. */
export const ASSET_TEXT_SOURCE_KIND = "asset_text";

/** Assets reconciled per run - bounds embedding cost of one sweep. */
export const RAG_ASSET_SYNC_BATCH = 100;

/** Outcome of one {@link syncAssetTexts} run. */
export interface RagAssetSyncSummary {
  /** Documents ingested or refreshed this run. */
  indexed: number;
  /** Documents whose content hash already matched. */
  unchanged: number;
  /** Documents removed because their asset no longer exists. */
  removed: number;
  /** Assets that could not be processed (provider or write failure). */
  failed: number;
}

/** Options for {@link syncAssetTexts}. */
export interface RagAssetSyncOptions {
  /** Assets processed per page; the sweep always pages through every asset. */
  limit?: number;
  /** Embedding function; without one documents are stored lexically only. */
  embed?: EmbedFn;
}

/** The text indexed for one asset: its alt text when present, else the filename. */
export function assetText(filename: string, altText: string | null,): string {
  const alt = altText?.trim() ?? "";
  return alt ? alt : filename;
}

interface AssetLink {
  entity_type: string;
  entity_id: string;
}

/**
 * Resolve the RAG scope of one asset from its owner and active links.
 * @param ownerId - asset owner (always the user scope)
 * @param links - active links of the asset
 * @param chatWorlds - world id per chat id for linked chats
 * @returns scope with chat/world only when a link provides them
 */
export function assetScope(
  ownerId: string,
  links: readonly AssetLink[],
  chatWorlds: ReadonlyMap<string, string | null>,
): RagScope {
  const scope: RagScope = { userId: ownerId, };
  const chat = links
    .filter((link,) => link.entity_type === AssetLinkEntity.Chat)
    .map((link,) => link.entity_id)
    .sort()[0];

  if (chat !== undefined) {
    scope.chatId = chat;
    const worldId = chatWorlds.get(chat,);
    if (worldId) { scope.worldId = worldId; }
  }

  if (!scope.worldId) {
    const world = links
      .filter((link,) => link.entity_type === AssetLinkEntity.World)
      .map((link,) => link.entity_id)
      .sort()[0];

    if (world !== undefined) { scope.worldId = world; }
  }

  return scope;
}

interface AssetPageRow {
  id: string;
  owner_id: string;
  filename: string;
  alt_text: string | null;
  created_at: string;
}

/** One keyset page of assets after `cursor` on (created_at, id). */
async function fetchAssetPage(
  db: Kysely<DB>,
  batchSize: number,
  cursor: { createdAt: string; id: string } | null,
): Promise<AssetPageRow[]> {
  return db
    .selectFrom("assets",)
    .select(["id", "owner_id", "filename", "alt_text", "created_at",],)
    .where((eb,) =>
      cursor === null
        ? eb.val(true,)
        : sql<
          SqlBool
        >`("assets"."created_at" > ${cursor.createdAt} or ("assets"."created_at" = ${cursor.createdAt} and "assets"."id" > ${cursor.id}))`
    )
    .orderBy("created_at", "asc",)
    .orderBy("id", "asc",)
    .limit(batchSize,)
    .execute();
}

/**
 * Reconcile `asset_text` RAG documents with the asset table.
 * @param db - Kysely handle
 * @param opts - batch size and the optional embedding function
 * @returns counts of indexed, unchanged, removed and failed assets
 */
export async function syncAssetTexts(
  db: Kysely<DB>,
  opts: RagAssetSyncOptions = {},
): Promise<RagAssetSyncSummary> {
  const summary: RagAssetSyncSummary = { indexed: 0, unchanged: 0, removed: 0, failed: 0, };
  const logger = getLogger();

  const batchSize = Math.max(1, Math.floor(opts.limit ?? RAG_ASSET_SYNC_BATCH,),);

  // Anti-join in SQL: only true orphans come back, however large the
  // asset/document tables grow (no whole-table loads into JS).
  const orphanIds = (await db
    .selectFrom("rag_documents",)
    .select("rag_documents.id",)
    .leftJoin("assets", "assets.id", "rag_documents.source_id",)
    .where("rag_documents.source_kind", "=", ASSET_TEXT_SOURCE_KIND,)
    .where("assets.id", "is", null,)
    .execute()).map((row,) => row.id);

  for (let start = 0; start < orphanIds.length; start += batchSize) {
    await db.deleteFrom("rag_documents",)
      .where("id", "in", orphanIds.slice(start, start + batchSize,),)
      .execute();
  }

  summary.removed = orphanIds.length;

  // Keyset-page through every asset on (created_at, id): a bare LIMIT would
  // re-scan only the oldest batch on every run and newer assets would never
  // be indexed. The content-hash short-circuit in ingest keeps unchanged
  // assets cheap.
  let cursor: { createdAt: string; id: string } | null = null;
  for (;;) {
    const assets = await fetchAssetPage(db, batchSize, cursor,);

    if (assets.length === 0) { break; }

    const ids = assets.map((asset,) => asset.id);
    const links = await db
      .selectFrom("asset_links",)
      .select(["asset_id", "entity_type", "entity_id",],)
      .where("asset_id", "in", ids,)
      .where("archived_at", "is", null,)
      .execute();

    const linksByAsset = new Map<string, AssetLink[]>();
    for (const link of links) {
      const list = linksByAsset.get(link.asset_id,) ?? [];
      list.push({ entity_type: link.entity_type, entity_id: link.entity_id, },);
      linksByAsset.set(link.asset_id, list,);
    }

    const chatIds = links
      .filter((link,) => link.entity_type === AssetLinkEntity.Chat)
      .map((link,) => link.entity_id);

    const chatWorlds = new Map<string, string | null>();
    if (chatIds.length > 0) {
      const chats = await db
        .selectFrom("chats",)
        .select(["id", "world_id",],)
        .where("id", "in", chatIds,)
        .execute();

      for (const chat of chats) { chatWorlds.set(chat.id, chat.world_id,); }
    }

    const unavailable: EmbedFn = () => Promise.reject(new Error("rag embeddings unavailable",),);
    const embed = opts.embed ?? unavailable;

    for (const asset of assets) {
      const input: RagDocumentInput = {
        sourceKind: ASSET_TEXT_SOURCE_KIND,
        sourceId: asset.id,
        title: asset.filename,
        text: assetText(asset.filename, asset.alt_text,),
        scope: assetScope(asset.owner_id, linksByAsset.get(asset.id,) ?? [], chatWorlds,),
        meta: { filename: asset.filename, hasAltText: Boolean(asset.alt_text?.trim(),), },
      };

      try {
        const result = await ingestRagDocument(db, embed, input, {
          ...(opts.embed === undefined ? { embeddings: false, } : {}),
        },);

        if (result.status === "ingested") { summary.indexed++; }
        else if (result.status === "unchanged") { summary.unchanged++; }
        else { summary.failed++; }
      } catch (error) {
        summary.failed++;
        logger.debug("rag asset text sync failed", {
          assetId: asset.id,
          err: error instanceof Error ? error.message : String(error,),
        },);
      }
    }

    const last = assets[assets.length - 1]!;
    cursor = { createdAt: last.created_at, id: last.id, };
    if (assets.length < batchSize) { break; }
  }

  return summary;
}
