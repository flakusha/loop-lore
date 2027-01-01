// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * pending-message-sse.ts — publish pending-message state changes on the
 * chat's live stream. The ask_user outbox is the only source of changes: one
 * drained event becomes one `pending_message:changed` control frame.
 */
import type { AskUserContract, } from "../../generation/ask-user";
import { askUserContract, } from "../../generation/ask-user";
import { jsonStringifyOr, } from "../../utils";
import { pushHarnessFrame, } from "./turn-sse";

/** Control frame name consumed by the Alpine chat SSE handler. */
export const PENDING_MESSAGE_CHANGED = "pending_message:changed";

/**
 * Drain the outbox and publish the current state once per change. A caller
 * that drains again publishes nothing — replayed answers cannot fire twice.
 * @param contract - the shared in-memory contract (injectable for tests)
 * @returns the number of frames published
 */
export function publishPendingMessageChanges(contract: AskUserContract = askUserContract,): number {
  let published = 0;
  for (const event of contract.drainOutbox()) {
    pushHarnessFrame(event.chatId, {
      event: PENDING_MESSAGE_CHANGED,
      line: jsonStringifyOr(contract.pendingMessageState(event.chatId,),),
    },);

    published += 1;
  }

  return published;
}
