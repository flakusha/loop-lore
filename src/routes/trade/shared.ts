// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { t, } from "elysia";
import type { Db, } from "../../db";
import { checkMechanicEnabled, RpgMechanic, } from "../../rpg/service/world-gate";
import type { TradeService, } from "../../services/trade";
import { Id, } from "../../validation/schemas";
import { jsonError, } from "../http-utils";
import { requireWorldAccess, } from "../worlds/access";

/** One line of an item transfer within a trade. */
export const tradeLineSchema = t.Object({
  worldItemId: Id,
  quantity: t.Integer({ minimum: 1, },),
},);

export const executeBody = t.Object({
  buyerActorId: Id,
  sellerActorId: Id,
  buyerItems: t.Array(tradeLineSchema,),
  sellerItems: t.Array(tradeLineSchema,),
  price: t.Integer({ minimum: 0, },),
},);

export const executeResponse = t.Object({
  ok: t.Boolean(),
  success: t.Boolean(),
  pricePaid: t.Optional(t.Integer(),),
  itemsOffered: t.Optional(t.Array(Id,),),
  itemsRequested: t.Optional(t.Array(Id,),),
  reason: t.Optional(t.String(),),
},);

/** Options shared by every trade sub-plugin. */
export interface TradeRoutesOptions {
  database: Db;
  svc: () => TradeService;
}

/**
 * Trade routes all live under a world; actor ownership alone is not access.
 * @param opts - shared trade route options
 * @param worldId - world from the route params
 * @param userId - authenticated caller
 * @param userRole - caller role from the derive chain
 */
export async function requireTradeWorldAccess(
  opts: TradeRoutesOptions,
  worldId: string,
  userId: string,
  userRole: string | null,
): Promise<Response | null> {
  const worldErr = await requireWorldAccess(opts.database, worldId, userId, userRole,);
  if (worldErr) { return worldErr; }
  const gate = await checkMechanicEnabled(opts.database, worldId, RpgMechanic.Trading,);
  if (!gate.allowed) {
    return jsonError(gate.reason ?? "RPG trading is not enabled for this world", 403,);
  }

  return null;
}
