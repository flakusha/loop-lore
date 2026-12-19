// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/db/migrations/049_asset_phash.ts
//
// 049_asset_phash - opt-in perceptual hash on assets.
//
// Nullable, no default: existing rows and every upload that does not opt in
// stay NULL. The value is a similarity signal only; it is never part of the
// SHA-256 dedup key or the uq_assets_owner_content_* partial indexes.

import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("assets",)
    .addColumn("phash", "text",)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("assets",)
    .dropColumn("phash",)
    .execute();
}
