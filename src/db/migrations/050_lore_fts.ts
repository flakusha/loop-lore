// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 050_lore_fts - FTS5 index over lorebook activation keys.
 *
 * Prompt-time lore activation matches an entry's `keys` / `key_groups` against
 * the conversation scan window. Both source tables (`actor_lore_entries`,
 * `world_lore_entries`) are indexed here so the injector can prefilter
 * candidates with one MATCH query instead of compiling a regex per entry, per
 * turn. The index stores only the activation key text - never entry content -
 * so a whole-doc dump stays impossible by construction.
 *
 * `entry_id`/`source` are UNINDEXED payload columns: the prefilter reads them
 * back, while the FTS column carries the searchable key text. Triggers keep
 * the index in lock-step with both source tables.
 */
import { type Kysely, sql, } from "kysely";

export async function up(db: Kysely<unknown>,): Promise<void> {
  await sql`CREATE VIRTUAL TABLE lore_fts USING fts5(
    entry_id UNINDEXED,
    source UNINDEXED,
    keys
  )`.execute(db,);

  await sql`CREATE TRIGGER actor_lore_entries_fts_ai
    AFTER INSERT ON actor_lore_entries BEGIN
      INSERT INTO lore_fts(entry_id, source, keys)
      VALUES (new.id, 'actor', coalesce(new.keys, '') || ' ' || coalesce(new.key_groups, ''));
    END`.execute(db,);

  await sql`CREATE TRIGGER actor_lore_entries_fts_au
    AFTER UPDATE OF keys, key_groups ON actor_lore_entries BEGIN
      DELETE FROM lore_fts WHERE entry_id = old.id AND source = 'actor';
      INSERT INTO lore_fts(entry_id, source, keys)
      VALUES (new.id, 'actor', coalesce(new.keys, '') || ' ' || coalesce(new.key_groups, ''));
    END`.execute(db,);

  await sql`CREATE TRIGGER actor_lore_entries_fts_ad
    AFTER DELETE ON actor_lore_entries BEGIN
      DELETE FROM lore_fts WHERE entry_id = old.id AND source = 'actor';
    END`.execute(db,);

  await sql`CREATE TRIGGER world_lore_entries_fts_ai
    AFTER INSERT ON world_lore_entries BEGIN
      INSERT INTO lore_fts(entry_id, source, keys)
      VALUES (new.id, 'world', coalesce(new.keys, '') || ' ' || coalesce(new.key_groups, ''));
    END`.execute(db,);

  await sql`CREATE TRIGGER world_lore_entries_fts_au
    AFTER UPDATE OF keys, key_groups ON world_lore_entries BEGIN
      DELETE FROM lore_fts WHERE entry_id = old.id AND source = 'world';
      INSERT INTO lore_fts(entry_id, source, keys)
      VALUES (new.id, 'world', coalesce(new.keys, '') || ' ' || coalesce(new.key_groups, ''));
    END`.execute(db,);

  await sql`CREATE TRIGGER world_lore_entries_fts_ad
    AFTER DELETE ON world_lore_entries BEGIN
      DELETE FROM lore_fts WHERE entry_id = old.id AND source = 'world';
    END`.execute(db,);

  await sql`INSERT INTO lore_fts(entry_id, source, keys)
    SELECT id, 'actor', coalesce(keys, '') || ' ' || coalesce(key_groups, '') FROM actor_lore_entries`.execute(db,);

  await sql`INSERT INTO lore_fts(entry_id, source, keys)
    SELECT id, 'world', coalesce(keys, '') || ' ' || coalesce(key_groups, '') FROM world_lore_entries`.execute(db,);
}

export async function down(db: Kysely<unknown>,): Promise<void> {
  // FTS triggers must go before their virtual table; shadow tables cascade.
  await sql`DROP TRIGGER IF EXISTS world_lore_entries_fts_ad`.execute(db,);
  await sql`DROP TRIGGER IF EXISTS world_lore_entries_fts_au`.execute(db,);
  await sql`DROP TRIGGER IF EXISTS world_lore_entries_fts_ai`.execute(db,);
  await sql`DROP TRIGGER IF EXISTS actor_lore_entries_fts_ad`.execute(db,);
  await sql`DROP TRIGGER IF EXISTS actor_lore_entries_fts_au`.execute(db,);
  await sql`DROP TRIGGER IF EXISTS actor_lore_entries_fts_ai`.execute(db,);
  await sql`DROP TABLE IF EXISTS lore_fts`.execute(db,);
}
