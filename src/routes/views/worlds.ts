// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { visibleWorldsTo, } from "./access";
import { htmlResponse, } from "./layout";
import { loadWorldDetailViewModel, serveWorldDetailContent, } from "./worlds-detail";
import { defaultTranslator, loadWorldListCards, renderWorldCard, type WorldListRow, } from "./worlds-list";

export { loadWorldDetailViewModel, serveWorldDetailContent, };

/**
 * @param database
 * @param userId
 * @param userRole
 * @returns the worlds list HTML fragment for this viewer
 */
export async function loadWorldsListViewModel(
  database: Kysely<DB>,
  userId: string | null,
  userRole: string | null,
): Promise<WorldListRow[]> {
  let qb = database.selectFrom("worlds",).selectAll().orderBy("name", "asc",).limit(100,);
  // Every viewer arm filters (visibleWorldsTo): anonymous callers match
  // nothing, the guest tier sees public worlds only.
  qb = qb.where(visibleWorldsTo({ userId, userRole, },),);

  const worlds = await qb.execute();
  return worlds.map((w,) => ({
    id: w.id,
    name: w.name,
    description: w.description,
    updated_at: w.updated_at,
  }));
}

async function serveWorldsListDb(
  database: Kysely<DB>,
  userId: string | null,
  userRole: string | null,
  translate?: (key: string,) => string,
): Promise<Response> {
  const worlds = await loadWorldsListViewModel(database, userId, userRole,);

  if (worlds.length === 0) {
    const tr = translate ?? defaultTranslator;
    return htmlResponse(`<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">🌍</div>
      <div class="title">${tr("worlds.noWorldsFound",)}</div>
      <div class="description">${tr("worlds.createFirstWorld",)}</div>
    </div>`,);
  }

  const items = (await loadWorldListCards(database, worlds,))
    .map((card,) => renderWorldCard(card, Date.now(), translate,))
    .join("",);

  return htmlResponse(items,);
}

export { serveWorldsListDb, };
