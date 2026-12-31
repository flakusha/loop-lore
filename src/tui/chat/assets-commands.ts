// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** `/assets` — list assets linked to the current chat. */
import { listChatAssets, } from "./api";
import type { ChatWidget, } from "./index";

/** @param chat - active chat widget */
export async function listAssetsFlow(chat: ChatWidget,): Promise<void> {
  if (!chat.chatId) {
    chat.showError("No active chat.",);
    return;
  }

  const result = await listChatAssets(chat.chatId, chat.sessionToken,);
  if (!result.ok) {
    chat.showError(result.error,);
    return;
  }

  if (result.assets.length === 0) {
    chat.addMessage({
      id: crypto.randomUUID(),
      role: "system",
      content: "No assets linked to this chat.",
    },);

    return;
  }

  const lines = result.assets.map((asset,) => {
    const name = asset.filename || "(unnamed)";
    const type = asset.mime_type || asset.asset_type || "";
    const meta = type ? ` [${type}]` : "";
    return `- ${asset.id}  ${name}${meta}  /api/v1/assets/${encodeURIComponent(asset.id,)}/raw`;
  },);

  chat.addMessage({
    id: crypto.randomUUID(),
    role: "system",
    content: `Chat assets (${result.assets.length}):\n${lines.join("\n",)}`,
  },);
}
