// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** `/assets` — list assets linked to the current chat. */
import { deleteAsset, listChatAssets, } from "./api";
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

/** Return true when `trimmed` is an `/asset-delete` or `/delasset` command. */
export function tryHandleAssetDeleteCommand(
  chat: ChatWidget,
  trimmed: string,
  onDeleted: () => void,
): boolean {
  if (!/^\/(asset-delete|delasset)(\s|$)/.test(trimmed,)) { return false; }

  const assetId = trimmed.replace(/^\/(asset-delete|delasset)\s*/, "",).trim();
  chat.input.setValue("",);
  chat.completer.update("",);
  void deleteAssetFlow(chat, assetId, onDeleted,);
  return true;
}

/** `/asset-delete <assetId>` (alias `/delasset`) submit flow: delete, report. */
export async function deleteAssetFlow(
  chat: ChatWidget,
  assetId: string,
  onDeleted: () => void,
): Promise<void> {
  if (!assetId) {
    chat.showError("Usage: /asset-delete <assetId> — delete one of your assets.",);
    return;
  }

  const result = await deleteAsset(chat, assetId,);
  if (!result.ok) {
    chat.showError(result.error,);
    return;
  }

  onDeleted();
  chat.addMessage({
    id: crypto.randomUUID(),
    role: "system",
    content: `Deleted asset ${assetId}`,
  },);
}
