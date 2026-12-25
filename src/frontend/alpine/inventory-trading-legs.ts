// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NPC trade-leg helpers for the trading panel.
 *
 * Split out of `inventory-trading.ts` (size gate): the buy/sell leg builders
 * and their POST helper are `this`-free (state passed in), so they move
 * verbatim without changing the Alpine scope shape.
 */
import { safeResponseJson, } from "../../utils";
import {
  routeErrorMessage,
  rowsValue,
  selectedRows,
  type TradeLine,
  tradeLines,
} from "../inventory/trade-panel.js";
import { apiFetch, } from "./htmx.js";
import { t, } from "./i18n.js";
import type { InventoryTradingState, } from "./inventory-trading.js";
import { jsonBody, } from "./json.js";
import { log as rootLog, } from "./logger.js";

const log = rootLog.child({ module: "inventory-trading-legs", },);

/** Route body for one NPC trade leg (buy-: buyerActorId/sellerItems; sell-: sellerActorId/buyerItems). */
type NpcTradePayload = {
  buyerActorId?: string;
  sellerActorId?: string;
  npcActorId: string;
  sellerItems?: TradeLine[];
  buyerItems?: TradeLine[];
  price: number;
};

/**
 * Trade one side's selection: guard ids, build lines, POST the NPC route.
 * Buy moves NPC rows to the player; sell moves player rows to the NPC.
 * @param state Trading state (this).
 * @param side Selection side to settle.
 */
export async function tradeSide(state: InventoryTradingState, side: "player" | "npc",): Promise<void> {
  const worldId = state._worldId;
  const playerActorId = state._playerActorId;
  const npcActorId = state._npcActorId;
  if (!worldId || !playerActorId || !npcActorId) {
    return;
  }

  const rows = selectedRows(
    side === "player" ? state.playerItems : state.npcItems,
    side === "player" ? state.draft.playerIds : state.draft.npcIds,
  );

  if (rows.length === 0) {
    return;
  }

  const lines = tradeLines(rows,);
  const price = rowsValue(rows,);
  const leg = side === "player" ? "sell-to-npc" : "buy-from-npc";
  const payload: NpcTradePayload = side === "player"
    ? { sellerActorId: playerActorId, npcActorId, buyerItems: lines, price, }
    : { buyerActorId: playerActorId, npcActorId, sellerItems: lines, price, };

  await runLeg(state, `/api/v1/worlds/${worldId}/trade/${leg}`, payload, side,);
}

/**
 * One trade leg: POST the NPC route, then refetch both lists and drop fulfilled ids.
 * @param state Trading state (this).
 * @param url NPC trade route.
 * @param payload Route body.
 * @param clearSide Draft side to clear on success.
 * @returns {Promise<void>}
 */
async function runLeg(
  state: InventoryTradingState,
  url: string,
  payload: NpcTradePayload,
  clearSide: "player" | "npc",
): Promise<void> {
  state.busy = true;
  state.error = "";
  state.message = "";
  const result = await mutate(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", },
    body: jsonBody(payload,),
  },);

  state.busy = false;
  if (!result.ok) {
    state.error = result.message ?? t("status.tradeFailed",);

    return;
  }

  state.draft = clearSide === "player" ? { ...state.draft, playerIds: [], } : { ...state.draft, npcIds: [], };
  state.message = t("status.tradeConfirmed",);
  await state.load();
}

/** POST helper: false on transport error or non-2xx. */
async function mutate(url: string, init: RequestInit,): Promise<{ ok: boolean; message?: string }> {
  try {
    const res = await apiFetch(url, init,);
    if (res.ok) { return { ok: true, }; }
    const reason = routeErrorMessage(await safeResponseJson(res,) ?? ({}), "",);

    return { ok: false, message: reason.length > 0 ? reason : undefined, };
  } catch (error) {
    log.error("NPC trade request failed", error instanceof Error ? error : undefined, { url, },);

    return { ok: false, };
  }
}
