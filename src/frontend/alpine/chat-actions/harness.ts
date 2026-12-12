// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Frontend handlers for harness navigation actions. */
import { log as rootLog, } from "../logger";
import type { ChatState, } from "../types";
import type { DispatchCtx, } from "./generation-helpers";

export type HarnessActionHandler = (
  ctx: DispatchCtx & Partial<ChatState>,
  payload: Record<string, unknown> | null,
  chatId: string,
) => Promise<void> | void;

const log = rootLog.child({ module: "chat-actions", },);

export const harnessActionHandlers: Record<string, HarnessActionHandler> = {
  "harness-open": (_ctx, payload,) => {
    const tab = payload?.tab === "harnessQueue" ? "harnessQueue" : "harness";
    window.location.assign(`/admin?tab=${encodeURIComponent(tab,)}`,);
  },

  "review-entity": (_ctx, payload,) => {
    log.info("review-entity action — display only", { payload, },);
  },
};
