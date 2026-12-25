// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service — asset_text RAG producer (F5).
 *
 * Mirrors an asset's searchable text (alt_text + filename) into the RAG
 * store as one `asset_text` document keyed by asset id, so asset metadata
 * is retrievable alongside uploaded documents. Scope stamp (RQ-6): the
 * owner is always the user scope; world/chat scopes are added only when
 * an active asset_link of that entity type exists; an unlinked asset is
 * user-scoped only. Link changes do not re-scope in v1 — the next sync
 * (create/update) picks the then-current links up.
 *
 * Best-effort by contract: embed failures degrade to lexical-only
 * ingestion, and callers wrap the sync so a RAG failure never fails the
 * asset write. Encrypted assets are skipped entirely — their alt text is
 * plaintext metadata and must not leak into the (unencrypted) RAG store.
 */
import type { Kysely, } from "kysely";
import { AssetLinkEntity, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { embedText, } from "../../../../../src/memory/embed-provider";
import { ingestRagDocument, removeRagDocument, } from "../../../../../src/rag/ingest/ingest";
import type { EmbedFn, RagScope, } from "../../../../../src/rag/ingest/types";
import { getAssetLinks, } from "./links";
import type { AssetRecord, } from "./types";

export const ASSET_TEXT_SOURCE_KIND = "asset_text" as const;

/**
 * Searchable text for an asset: alt_text line, then filename line.
 * @param asset - asset row (or the fields the producer needs)
 * @returns joined text, or null when neither field carries text
 */
export function assetRagText(asset: Pick<AssetRecord, "alt_text" | "filename">,): string | null {
  const parts = [asset.alt_text?.trim(), asset.filename?.trim(),].filter(
    (part,): part is string => part !== undefined && part !== "",
  );

  return parts.length > 0 ? parts.join("\n",) : null;
}

/**
 * RQ-6 scope stamp for an asset document.
 * @param database - request-scoped Kysely handle
 * @param asset - asset row
 * @returns owner user scope, plus world/chat ids from active links when present
 */
export async function resolveAssetRagScope(
  database: Kysely<DB>,
  asset: Pick<AssetRecord, "id" | "owner_id">,
): Promise<RagScope> {
  const scope: RagScope = { userId: asset.owner_id, };
  const links = await getAssetLinks(database, asset.id,);
  // Multiple links of one type: RagScope carries one id per axis, so take
  // the lexicographically first for a deterministic stamp.
  const worldIds = links
    .filter((link,) => link.entity_type === AssetLinkEntity.World)
    .map((link,) => link.entity_id)
    .sort();

  if (worldIds[0]) { scope.worldId = worldIds[0]; }

  const chatIds = links
    .filter((link,) => link.entity_type === AssetLinkEntity.Chat)
    .map((link,) => link.entity_id)
    .sort();

  if (chatIds[0]) { scope.chatId = chatIds[0]; }

  return scope;
}

/**
 * Re-stamp an asset_text document's scope from current links (link/unlink
 * paths): scope-only update, no re-embed. No-op when no document exists or
 * the resolved scope already equals the stored scope.
 * @param database - request-scoped Kysely handle
 * @param asset - asset identity fields
 */
export async function restampAssetRagScope(
  database: Kysely<DB>,
  asset: Pick<AssetRecord, "id" | "owner_id">,
): Promise<void> {
  const scope = await resolveAssetRagScope(database, asset,);
  const userId = scope.userId ?? null;
  const worldId = scope.worldId ?? null;
  const chatId = scope.chatId ?? null;
  const existing = await database.selectFrom("rag_documents",)
    .select(["scope_user_id", "scope_world_id", "scope_chat_id",],)
    .where("source_kind", "=", ASSET_TEXT_SOURCE_KIND,)
    .where("source_id", "=", asset.id,)
    .executeTakeFirst();

  if (!existing) { return; }
  if (
    (existing.scope_user_id ?? null) === userId &&
    (existing.scope_world_id ?? null) === worldId &&
    (existing.scope_chat_id ?? null) === chatId
  ) {
    return;
  }

  await database
    .updateTable("rag_documents",)
    .set({
      scope_user_id: userId,
      scope_world_id: worldId,
      scope_chat_id: chatId,
      updated_at: Date.now(),
    },)
    .where("source_kind", "=", ASSET_TEXT_SOURCE_KIND,)
    .where("source_id", "=", asset.id,)
    .execute();
}

/**
 * Sync one asset into the RAG store (ingest current text, or remove the
 * document when no text remains). Throws on store failure — callers wrap
 * best-effort (create/update/delete sites log and continue).
 * @param database - request-scoped Kysely handle
 * @param asset - asset row as stored
 * @param embed - embedder (defaults to the shared provider; tests inject a fake)
 */
export async function syncAssetRagText(
  database: Kysely<DB>,
  asset: AssetRecord,
  embed: EmbedFn = embedText,
): Promise<void> {
  if (asset.encryption_tier !== "public" || asset.encrypted_key_id !== null) { return; }

  const text = assetRagText(asset,);
  if (text === null) {
    await removeRagDocument(database, ASSET_TEXT_SOURCE_KIND, asset.id,);
    return;
  }

  const input = {
    sourceKind: ASSET_TEXT_SOURCE_KIND,
    sourceId: asset.id,
    title: asset.filename,
    text,
    scope: await resolveAssetRagScope(database, asset,),
    meta: { assetId: asset.id, filename: asset.filename, },
  };

  const result = await ingestRagDocument(database, embed, input,);
  if (result.status === "failed" && result.reason?.startsWith("embedding_failed",)) {
    // Embedder down: keep the document lexically searchable instead of
    // dropping the producer update on the floor.
    await ingestRagDocument(database, embed, input, { embeddings: false, },);
  }
}

/**
 * Remove an asset's RAG document (delete path). Throws on store failure —
 * the delete caller wraps best-effort.
 * @param database - request-scoped Kysely handle
 * @param assetId - deleted asset id
 */
export async function removeAssetRagText(database: Kysely<DB>, assetId: string,): Promise<void> {
  await removeRagDocument(database, ASSET_TEXT_SOURCE_KIND, assetId,);
}
