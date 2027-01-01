// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * 076_rpg_mechanics_optins — additive per-world RPG economy/trading/theft opt-ins.
 *
 * `rpg_loot` already covers looting. New flags default off (0) so existing worlds
 * keep behavior unless explicitly opted in. `rpg_theft` is high-risk and must stay
 * off by default.
 */
import type { Kysely, } from "kysely";

export async function up(database: Kysely<unknown>,): Promise<void> {
  await database.schema
    .alterTable("worlds",)
    .addColumn("rpg_economy", "integer", (col,) => col.notNull().defaultTo(0,),)
    .execute();

  await database.schema
    .alterTable("worlds",)
    .addColumn("rpg_trading", "integer", (col,) => col.notNull().defaultTo(0,),)
    .execute();

  await database.schema
    .alterTable("worlds",)
    .addColumn("rpg_theft", "integer", (col,) => col.notNull().defaultTo(0,),)
    .execute();
}

export async function down(database: Kysely<unknown>,): Promise<void> {
  await database.schema.alterTable("worlds",).dropColumn("rpg_theft",).execute();
  await database.schema.alterTable("worlds",).dropColumn("rpg_trading",).execute();
  await database.schema.alterTable("worlds",).dropColumn("rpg_economy",).execute();
}
