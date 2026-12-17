// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/characters/sources/types.ts
//
// Shared contract for remote character sources (Chub, ...): normalised
// search results, card download-bytes, and provenance for import.

export interface SourceCharacter {
  provider: string;
  remoteId: string;
  name: string;
  creator?: string;
  description?: string;
  tags: string[];
  nsfw: boolean;
  avatarUrl?: string;
  downloads?: number;
  updatedAt?: string;
}

export interface SourceSearchQuery {
  q?: string;
  page?: number;
  pageSize?: number;
  nsfw?: boolean;
  tags?: string[];
  excludeTags?: string[];
  sort?: string;
}

export interface SourcePage {
  items: SourceCharacter[];
  total: number;
  page: number;
  pageSize: number;
}

export type SourceHealth = "ok" | "rate_limited" | "blocked" | "needs_key";

export interface CharacterSource {
  id: string;
  hosts: readonly string[];
  health(): SourceHealth;
  search(query: SourceSearchQuery,): Promise<SourcePage>;
  download(remoteId: string,): Promise<Buffer>;
  avatarUrl?(remoteId: string,): string | undefined;
}

export interface SourceProvenance {
  host: string;
  remoteId: string;
  url?: string;
  fetchedAt: string;
}
