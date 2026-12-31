// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema/seeding.ts — config-driven user + content seeding section
//
// Enables seeding additional users with specific roles on startup, for fast
// retesting across permission tiers (TASK-user-seeding-role-expansion), plus
// seedable content (characters / worlds / chats) owned by those users
// (TASK-content-seeding-environment-overrides).
//
// Users are created idempotently (skipped if the username already exists) with
// a BCrypt password hash and a mirror actor row (so they can own chats/entities
// via chat_participants.actor_id → actors.id, matching the bootstrap-admin
// pattern in src/db/seed.ts).
//
// Passwords may reference env vars as "${VAR_NAME}" — resolved at seed time.
//
// Content seeding creates characters (as actors), worlds (+ locations), and
// chats (with participants), all owned by prepopulated users referenced by
// username. Environment-specific overrides (seeding.environments[<NODE_ENV>])
// may replace the base users / seedData for a given environment.

import type { LorebookData, } from "../../../../../src/characters/spec/lorebook";
import type { UserRole, } from "../../../../../src/db/enums-core/users";
import type { ItemCategory, ItemRarity, } from "../../../../../src/db/enums-story/items";
import type { QuestCategory, QuestStatus, QuestType, } from "../../../../../src/db/enums-story/quests";

/** */
export interface SeedUserConfig {
  /** Unique login username. Skipped if already present. */
  username: string;
  /**
   * Password, or "${ENV_VAR}" to resolve from the environment at seed time.
   * Env-only recommended for real passwords; never commit plaintext.
   */
  password: string;
  /** Role to assign. Must be a valid UserRole. */
  role: UserRole;
  /**
   * Seed a mirror actor row (default true — required to own chats/entities).
   * Set to false to skip the mirror actor.
   */
  seedActor?: boolean;
}

/** A seeded location within a seeded world (optional detail). */
export interface SeedLocation {
  /** Location name (unique per world). */
  name: string;
  /** Short description / flavor text. */
  description?: string;
}

/** A seeded character, stored as an `actors` row owned by a seeded user. */
export interface SeedCharacter {
  /** Display name of the character. */
  name: string;
  /** Username of the owner (must be seeded via seeding.users or already exist). */
  owner: string;
  /** Short description / hook. */
  description?: string;
  /** Free-form personality tags, stored as a JSON array. */
  personality?: string[];
  /** Visibility — "private" (default) or "public". */
  visibility?: "private" | "public";
}

/** A seeded world, owned by a seeded user. */
export interface SeedWorld {
  /** World name (unique per owner). */
  name: string;
  /** Username of the creator/owner. */
  creator: string;
  /** World description. */
  description?: string;
  /** Visibility — "private" (default) or "public". */
  visibility?: "private" | "public";
  /** Optional child locations to seed inside the world. */
  locations?: SeedLocation[];
  /** Optional item definitions to seed inside the world. */
  items?: SeedItem[];
  /** Optional quests to seed inside the world. */
  quests?: SeedQuest[];
  /**
   * Optional lorebook (TASK-lorebook-template-seeding). Reuses the canonical
   * `LorebookData` (src/characters/spec/lorebook); seeded into
   * `world_lore_entries` on world creation only.
   */
  lorebook?: LorebookData;
}

/** A seeded chat linking seeded users as participants. */
export interface SeedChat {
  /** Participant usernames (resolved to their mirror actor rows). */
  participants: string[];
  /** "direct" (default, 2 participants) or "group". */
  type?: "direct" | "group";
  /** Optional display name; defaults to joined participant usernames. */
  name?: string;
  /**
   * Initial system messages seeded into the chat on creation (in order).
   * Empty/omitted seeds no messages.
   */
  initialMessages?: string[];
}

/** A seeded item definition, created inside a seeded world. */
export interface SeedItem {
  /** Item name (unique not enforced — definitions are templates). */
  name: string;
  /** Short description / flavor text. */
  description?: string;
  /** Canonical ItemCategory (default "misc"). */
  category?: ItemCategory;
  /** Canonical ItemRarity (default "common"). */
  rarity?: ItemRarity;
  /** Max stack size for stackable items (default 1 = unique). */
  maxStack?: number;
  /** Gold value per unit (default 0). */
  value?: number;
  /** Weight per unit (default 0). */
  weight?: number;
}

/** A seeded quest, created inside a seeded world. */
export interface SeedQuest {
  /** Quest name. */
  name: string;
  /** Short description / hook. */
  description?: string;
  /** Completion mechanic (default "collection"). */
  type?: QuestType;
  /** Narrative category (default "side"). */
  category?: QuestCategory;
  /** Initial status (default "active"). */
  status?: QuestStatus;
  /** Objective target count (default 1). */
  target?: number;
}

/** Seedable content definitions, keyed by entity type. */
export interface SeedData {
  /** Seed characters (actors rows) before chats so they can participate. */
  characters?: SeedCharacter[];
  /** Seed worlds + optional child locations. */
  worlds?: SeedWorld[];
  /** Seed chats with the given participants. */
  chats?: SeedChat[];
}

/** Per-environment override — replaces the base field when present. */
export interface EnvironmentOverride {
  /** Replaces seeding.users entirely for this environment. */
  users?: SeedUserConfig[];
  /** Replaces seeding.seedData entirely for this environment. */
  seedData?: SeedData;
}

/** */
export interface SeedingConfig {
  /** Master switch — if false, no configured users/content are seeded. */
  enabled: boolean;
  /** Users to seed on startup (multi-user mode). */
  users: SeedUserConfig[];
  /** Content to seed on startup (owned by prepopulated users). */
  seedData?: SeedData;
  /**
   * Per-environment overrides keyed by NODE_ENV value (e.g. "development",
   * "testing", "staging"). When an entry matches the current NODE_ENV, its
   * `users` / `seedData` replace the base config fields when present.
   */
  environments?: Record<string, EnvironmentOverride>;
}
