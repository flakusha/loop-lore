// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Argument completion candidates for settled slash commands. */
import { listChatAssets, } from "./api";
import type { ArgCandidate, } from "./commands";
import { quickEmojis, } from "./message-tools-commands";
import { listRagDocuments, } from "./rag-config-commands";
import type { ChatHost, } from "./types";

/** Resolve candidates for `/asset-delete`, `/rag-reindex` and `/react`; null leaves usage hints. */
export async function loadArgCandidates(
  host: ChatHost,
  command: string,
): Promise<ArgCandidate[] | null> {
  const name = command.toLowerCase();
  if (name === "asset-delete" || name === "delasset") {
    if (!host.chatId) { return []; }

    const res = await listChatAssets(host.chatId, host.sessionToken,);
    if (!res.ok) { return []; }

    return res.assets.map((asset,) => ({ value: asset.id, label: `${asset.id} ${asset.filename}`, }));
  }

  if (name === "rag-reindex") {
    if (!host.chatId) { return []; }

    const res = await listRagDocuments({ chatId: host.chatId, }, host.sessionToken,);
    if (!res.ok) { return []; }

    return res.data.map((row,) => ({
      value: row.id,
      label: `${row.id} ${row.title ?? row.sourceKind ?? ""}`.trim(),
    }));
  }

  if (name === "react") {
    const res = await quickEmojis(host.sessionToken,);
    if (!res.ok) { return []; }

    return res.data.map((emoji,) => ({ value: emoji, }));
  }

  return null;
}

/** Filter argument candidates by case-insensitive value or label substring. */
export function filterArgCandidates(
  candidates: ArgCandidate[],
  prefix: string,
): ArgCandidate[] {
  const needle = prefix.toLowerCase();
  return needle
    ? candidates.filter((entry,) => {
      const value = entry.value.toLowerCase();
      const label = entry.label?.toLowerCase() ?? "";
      return value.includes(needle,) || label.includes(needle,);
    },)
    : [...candidates,];
}
