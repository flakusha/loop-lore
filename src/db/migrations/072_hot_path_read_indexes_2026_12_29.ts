// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 072_hot_path_read_indexes_2026_12_29 — composite/partial indexes for read
 * paths the 2026-12-29 index audit proved were scanning or sorting:
 * - RAG vector retrieval keysets on chunk_id but filters model/dimensions
 *   (rag/retrieve/vector.ts, rag/retrieve/retrieve.ts).
 * - character_avatars has no actor_id index, so VN cast projection and avatar
 *   lookups full-scan (chat/vn-cast-projection.ts,
 *   characters/services/avatar-service/crud.ts,
 *   characters/services/emotion-avatar-fallback.ts).
 * - aux telemetry ranking filters event_type and orders by created_at
 *   (aux-pipeline/aux-candidates.ts).
 * - asset keyset paging and archive sweep order by (created_at, id) / created_at
 *   over live rows (rag/ingest/asset-producer.ts, assets/lifecycle.ts).
 * - plan item listing filters (owner_id, chat_id) and orders by position.
 */
import { type Kysely, sql, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await sql`CREATE INDEX IF NOT EXISTS idx_rag_emb_model_dim_chunk
    ON rag_chunk_embeddings (model, dimensions, chunk_id)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_character_avatars_actor_sort
    ON character_avatars (actor_id, sort_order)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_character_avatars_actor_asset
    ON character_avatars (actor_id, asset_id)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_telemetry_events_type_created
    ON telemetry_events (event_type, created_at DESC)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_assets_created_id
    ON assets (created_at, id)`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_assets_live_created
    ON assets (created_at) WHERE archived_at IS NULL`.execute(database,);

  await sql`CREATE INDEX IF NOT EXISTS idx_plan_items_owner_chat_position
    ON plan_items (owner_id, chat_id, position, created_at)`.execute(database,);
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await sql`DROP INDEX IF EXISTS idx_plan_items_owner_chat_position`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_assets_live_created`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_assets_created_id`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_telemetry_events_type_created`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_character_avatars_actor_asset`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_character_avatars_actor_sort`.execute(database,);
  await sql`DROP INDEX IF EXISTS idx_rag_emb_model_dim_chunk`.execute(database,);
}
