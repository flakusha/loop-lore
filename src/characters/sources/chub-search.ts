// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/characters/sources/chub-search.ts
//
// Chub character-search mapping: query normalisation and search-node
// to SourceCharacter conversion. Extracted verbatim from chub.ts;
// ChubSource delegates to these functions.

import { asNumber, asRecord, asString, } from "../../utils";
import { toDate, } from "../../utils/date";
import { normalizeSourceQuery, } from "./normalize-query";
import type { NormalizedSourceQuery, } from "./normalize-query";
import type { SourceCharacter, SourceSearchQuery, } from "./types";

export const AVATAR_BASE = "https://avatars.charhub.io/avatars";

export function normalizeQuery(query: SourceSearchQuery,): NormalizedSourceQuery {
  return normalizeSourceQuery(query, "passthrough",);
}

function updatedAtOf(node: Record<string, unknown>,): string | undefined {
  const text = asString(node.updated_at,) ?? asString(node.created_at,);
  if (text !== undefined) { return text; }
  const epoch = asNumber(node.updated_at,) ?? asNumber(node.created_at,);
  return epoch === undefined ? undefined : toDate(epoch,).toISOString();
}

export function toSourceCharacter(node: Record<string, unknown>,): SourceCharacter | undefined {
  const remoteId = asString(node.fullPath,);
  if (remoteId === undefined) { return undefined; }
  const creator = asRecord(node.creator,);
  const tags = Array.isArray(node.topics,)
    ? node.topics.filter((tag,): tag is string => typeof tag === "string")
    : [];

  return {
    provider: "chub",
    remoteId,
    name: asString(node.name,) ?? remoteId.split("/",).pop() ?? remoteId,
    creator: asString(creator?.name,) ?? asString(node.creator,) ?? asString(node.username,),
    description: asString(node.description,)?.slice(0, 500,),
    tags,
    nsfw: !!node.nsfw,
    avatarUrl: `${AVATAR_BASE}/${remoteId}/avatar.webp`,
    downloads: asNumber(node.download_count,),
    updatedAt: updatedAtOf(node,),
  };
}
