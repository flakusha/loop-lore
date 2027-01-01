// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** `m` / `r` shortcuts for message-oriented overlays. */
import type { FullScreenOverlay, KeyBindingHost, } from "./app-keys";
import { targetMessageId, } from "./chat/message-tools-commands";

/** Handle `m` (message actions) and `r` (quick react); true when consumed. */
export function handleMessageOverlayKey(
  host: KeyBindingHost,
  data: string,
  overlayOpen: () => boolean,
  closeOtherOverlays: (keep: FullScreenOverlay,) => void,
): boolean {
  if (host.isTyping() || overlayOpen()) { return false; }

  if (data === "m") {
    if (host.chat.messages.length === 0) {
      host.chat.flashHint("No messages to act on.",);
      return true;
    }

    closeOtherOverlays(host.messageActions,);
    host.messageActions.show();
    return true;
  }

  if (data === "r") {
    if (!targetMessageId(host.chat,)) {
      host.updateStatus("No message to react to",);
      return true;
    }

    closeOtherOverlays(host.quickReact,);
    host.quickReact.show();
    return true;
  }

  return false;
}
