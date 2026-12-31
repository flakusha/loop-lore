// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/characters/sources/normalize-query.ts
//
// Shared query normalisation for character sources. q handling is
// per-source because upstreams differ (chub passes through; charavault
// drops empty/whitespace).

import { clampInt, } from "./http";
import type { SourceSearchQuery, } from "./types";

export interface NormalizedSourceQuery {
  q?: string;
  page: number;
  pageSize: number;
  nsfw: boolean;
  tags: string[];
  excludeTags: string[];
  sort?: string;
}

type QMode = "passthrough" | "trim-empty";

/**
 * Normalise a source search query into the common page/tag shape.
 * @param qMode - "passthrough" keeps q as-is; "trim-empty" drops blank q.
 */
export function normalizeSourceQuery(query: SourceSearchQuery, qMode: QMode,): NormalizedSourceQuery {
  return {
    q: qMode === "trim-empty" ? (query.q?.trim() ? query.q : undefined) : query.q,
    page: clampInt(query.page, 1, 1, Number.MAX_SAFE_INTEGER,),
    pageSize: clampInt(query.pageSize, 24, 1, 48,),
    nsfw: query.nsfw ?? false,
    tags: [...(query.tags ?? []),],
    excludeTags: [...(query.excludeTags ?? []),],
    sort: query.sort,
  };
}
