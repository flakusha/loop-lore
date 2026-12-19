// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Trade-history loader slice for the offers panel.
 *
 * Split out of `inventory-offers.ts` (size gate): the history state and its
 * loader move verbatim, spread into the offers Alpine scope
 * (`...offersHistorySlice`); the method runs with `this` bound to the merged
 * scope. Also owns the `routeError` body-unwrap helper the offers scope uses.
 */
import { safeResponseJson, } from "../../utils";
import type { TradeHistoryRow, } from "../inventory/trade-offers.js";
import { historyFromBody, routeErrorMessage, } from "../inventory/trade-panel.js";
import { apiFetch, } from "./htmx.js";
import { t, } from "./i18n.js";
import { log as rootLog, } from "./logger.js";

const log = rootLog.child({ module: "inventory-offers-history", },);

/** Surface a route error body: server `{ error }` first, legacy `{ message }` next. */
export async function routeError(res: Response, fallback: string,): Promise<string> {
  return routeErrorMessage((await safeResponseJson(res,)) ?? ({}), fallback,);
}

/** Sibling offers state the history slice reads and writes. */
export interface OffersHistoryHost {
  _worldId: string | null;
  _myActorId: string | null;
  history: TradeHistoryRow[];
  historyLoading: boolean;
  historyError: string;
}

/** History loader method; spread into the offers scope. */
export const offersHistorySlice = {
  history: [] as TradeHistoryRow[],
  historyLoading: false,
  historyError: "",

  async loadHistory(this: OffersHistoryHost,) {
    const worldId = this._worldId;
    const actorId = this._myActorId;
    if (!worldId || !actorId) { return; }
    this.historyLoading = true;
    this.historyError = "";
    try {
      const res = await apiFetch(
        `/api/v1/worlds/${worldId}/trade/history?actorId=${encodeURIComponent(actorId,)}&limit=20`,
      );

      if (this._myActorId !== actorId) { return; }
      if (!res.ok) {
        const historyMsg = await routeError(res, t("status.tradeHistoryLoadFailed",),);
        if (this._myActorId !== actorId) { return; }
        this.historyError = historyMsg;
        return;
      }

      const parsed = await safeResponseJson(res,) as unknown;
      if (this._myActorId !== actorId) { return; }
      if (parsed === null) { throw new Error("Malformed JSON response",); }
      this.history = historyFromBody(parsed,);
    } catch (error) {
      if (this._myActorId !== actorId) { return; }
      log.error("Failed to load trade history", error instanceof Error ? error : undefined, { actorId, },);
      this.historyError = t("status.tradeHistoryLoadFailed",);
    } finally {
      if (this._myActorId === actorId) { this.historyLoading = false; }
    }
  },
};
