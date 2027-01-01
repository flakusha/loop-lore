// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/frontend/alpine/user-notifications-stream.ts
//
// Shared SSE stream for the notification bell. One EventSource per tab,
// owned by this module; a single dispatcher listener fans out to every
// live bell instance (layout bell + chat header bell + htmx swaps).

import { NotificationsEvent, } from "../../validation/schemas/responses";
import { jsonParseOr, } from "./json";
import { parseOr, } from "./validation";

let bellStream: EventSource | null = null;
let bellListener: ((ev: MessageEvent,) => void) | null = null;
// Live bell instances. One dispatcher listener fans out to all of them, so
// the listener count on the shared stream stays at one no matter how many
// times the component mounts.
const bellSubscribers = new Set<(data: string,) => void>();

function ensureBellStream(): void {
  if (bellStream) { return; }
  bellStream = new EventSource("/api/v1/notifications/stream",);
  bellListener = (ev: MessageEvent,) => {
    // One bad subscriber must not block the others (or the stream).
    for (const sub of bellSubscribers) {
      try {
        sub(ev.data,);
      } catch (error) {
        console.error("notifications bell subscriber failed", error,);
      }
    }
  };

  bellStream.addEventListener("notifications", bellListener,);
}

function releaseBellStream(): void {
  // Another bell instance is still subscribed; keep the stream open.
  if (bellSubscribers.size > 0) { return; }
  if (bellStream && bellListener) { bellStream.removeEventListener("notifications", bellListener,); }
  bellStream?.close();
  bellStream = null;
  bellListener = null;
}

/**
 * Subscribe one bell instance to the shared notifications stream.
 * The stream is opened lazily and closed when the last subscriber leaves.
 * @param handler
 * @returns {function} Unsubscribe; closes the stream when no subscribers remain.
 */
export function subscribeBellStream(handler: (data: string,) => void,): () => void {
  ensureBellStream();
  bellSubscribers.add(handler,);

  return () => {
    bellSubscribers.delete(handler,);
    releaseBellStream();
  };
}

/**
 * Parse and validate one SSE "notifications" payload.
 * @param evData
 * @returns {object} `valid` is false when the payload failed validation.
 */
export function parseBellEvent(evData: string,): {
  valid: boolean;
  unreadCount: number | null;
  items: NotificationsEvent["items"];
} {
  let valid = true;
  const data = parseOr(
    NotificationsEvent,
    jsonParseOr(evData, null,),
    {
      unreadCount: 0,
      items: [],
    },
    () => {
      valid = false;
    },
  );

  return { valid, unreadCount: data.unreadCount, items: data.items, };
}
