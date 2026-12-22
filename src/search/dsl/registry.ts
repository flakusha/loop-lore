// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Omni-search DSL field registry and parser caps (slice U1).
 *
 * `DSL_FIELDS` is the single field source of truth the suggest endpoint
 * (slice B) and the pushdown slices derive from; aliases live in
 * {@link DSL_ALIASES}. Column/expression names are intentionally NOT stored
 * here: the pushdown slices own their SQL, this list owns which fields exist
 * per surface.
 */

/** Omni-search surfaces. `characters` is the `actors` table (plan A §1.4). */
export type DslSurface = "assets" | "chats" | "messages" | "characters";

/** Every surface, in fan-out order. */
export const DSL_SURFACES: readonly DslSurface[] = ["assets", "chats", "messages", "characters",];

/** Parser caps (plan A §3). The `q` maxLength cap lives in the route schema (OD-21: 500). */
export const DSL_MAX_FIELD_CLAUSES = 8;
export const DSL_MAX_CLAUSES = 16;
export const DSL_MAX_VALUE_LENGTH = 100;

/** Field support on one surface: EXISTS / DERIVED / MISSING (plan A §1). */
export type DslFieldStatus = "exists" | "derived" | "missing";

/** Value shape; drives range/compare parsing and validation. */
export type DslValueKind = "text" | "number" | "date" | "dims" | "surface";

/** Comparison shape of a clause. */
export type DslOperator = "eq" | "gt" | "gte" | "lt" | "lte" | "range";

/** One per-surface registry entry. */
export interface DslSurfaceSupport {
  status: DslFieldStatus;
  /** Case-insensitive enum vocabulary for this surface; omitted when unverified. */
  values?: readonly string[];
}

/** One registry field. */
export interface DslFieldSpec {
  kind: DslValueKind;
  /** Field-level vocabulary the parser validates (single-surface enums only). */
  values?: readonly string[];
  /** Unit suffix → multiplier for `kind: "number"` (OD-5: 1024ⁿ bytes, s/m/h seconds). */
  units?: Readonly<Record<string, number>>;
  /** Integer-only number field (width/height): decimals are a bad value, never silently never-matching. */
  integer?: boolean;
  /** Per-surface support; a surface absent here is unsupported on it. */
  surfaces: Readonly<Partial<Record<DslSurface, DslSurfaceSupport>>>;
}

/**
 * The field registry — canonical names only, aliases live in {@link DSL_ALIASES}.
 * Column/expression names are intentionally NOT stored here: the pushdown
 * slices own their SQL, this list owns which fields exist per surface.
 */
export const DSL_FIELDS: Readonly<Record<string, DslFieldSpec>> = {
  // Fan-out restriction; applies to every surface, so all four are supported.
  in: {
    kind: "surface",
    values: DSL_SURFACES,
    surfaces: {
      assets: { status: "exists", },
      chats: { status: "exists", },
      messages: { status: "exists", },
      characters: { status: "exists", },
    },
  },
  type: {
    kind: "text",
    surfaces: {
      assets: { status: "exists", values: ["image", "audio", "video", "model", "memory", "other",], },
      chats: { status: "exists", },
      messages: {
        status: "exists",
        values: [
          "text",
          "action",
          "narration",
          "system",
          "continuation",
          "music_link",
          "tool_result",
          "turn_skip",
          "job_status",
        ],
      },
      characters: { status: "exists", values: ["user", "character", "narrator", "system",], },
    },
  },
  mime: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  filename: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  ext: { kind: "text", surfaces: { assets: { status: "derived", }, }, },
  width: { kind: "number", integer: true, surfaces: { assets: { status: "exists", }, }, },
  height: { kind: "number", integer: true, surfaces: { assets: { status: "exists", }, }, },
  dims: { kind: "dims", surfaces: { assets: { status: "derived", }, }, },
  aspect: { kind: "number", surfaces: { assets: { status: "derived", }, }, },
  size: {
    kind: "number",
    units: { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, },
    surfaces: { assets: { status: "exists", }, },
  },
  duration: {
    kind: "number",
    units: { s: 1, m: 60, h: 3600, },
    surfaces: { assets: { status: "exists", }, },
  },
  created: {
    kind: "date",
    surfaces: {
      assets: { status: "exists", },
      chats: { status: "exists", },
      messages: { status: "exists", },
      characters: { status: "exists", },
    },
  },
  edited: {
    kind: "date",
    surfaces: {
      assets: { status: "missing", },
      chats: { status: "exists", },
      messages: { status: "exists", },
      characters: { status: "exists", },
    },
  },
  caption: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  owner: {
    kind: "text",
    surfaces: { assets: { status: "exists", }, characters: { status: "exists", }, },
  },
  "created-by": {
    kind: "text",
    surfaces: {
      assets: { status: "exists", },
      chats: { status: "exists", },
      characters: { status: "exists", },
    },
  },
  visibility: {
    kind: "text",
    surfaces: {
      assets: { status: "exists", values: ["private", "shared", "public",], },
      chats: { status: "exists", },
      messages: {
        status: "exists",
        values: ["visible", "hidden_by_user", "hidden_by_moderator", "auto_hidden", "redacted",],
      },
      characters: { status: "exists", values: ["private", "public",], },
    },
  },
  tag: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  license: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  hash: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  archived: {
    kind: "text",
    values: ["true", "false",],
    surfaces: { assets: { status: "exists", }, },
  },
  "belongs-to": { kind: "text", surfaces: { assets: { status: "derived", }, }, },
  "co-linked": { kind: "text", surfaces: { assets: { status: "derived", }, }, },
  mode: { kind: "text", surfaces: { chats: { status: "exists", }, }, },
  participant: {
    kind: "text",
    surfaces: { chats: { status: "exists", }, messages: { status: "exists", }, },
  },
  parent: {
    kind: "text",
    surfaces: { chats: { status: "exists", }, messages: { status: "exists", }, },
  },
  author: { kind: "text", surfaces: { messages: { status: "exists", }, }, },
  role: {
    kind: "text",
    values: ["user", "assistant", "character", "system",],
    surfaces: { messages: { status: "exists", }, },
  },
  "in-chat": { kind: "text", surfaces: { messages: { status: "exists", }, }, },
  model: { kind: "text", surfaces: { messages: { status: "exists", }, }, },
  provider: { kind: "text", surfaces: { messages: { status: "exists", }, }, },
  status: {
    kind: "text",
    values: ["sending", "confirmed", "failed", "partial", "rejected", "cancelled",],
    surfaces: { messages: { status: "exists", }, },
  },
  has: {
    kind: "text",
    surfaces: { messages: { status: "derived", }, characters: { status: "derived", }, },
  },
  name: { kind: "text", surfaces: { characters: { status: "exists", }, }, },
  desc: { kind: "text", surfaces: { characters: { status: "missing", }, }, },
  "edited-by": {
    kind: "text",
    surfaces: {
      assets: { status: "missing", },
      chats: { status: "missing", },
      messages: { status: "missing", },
      characters: { status: "missing", },
    },
  },
};

/** Alias → canonical field, optionally forcing a comparison operator. */
export interface DslAlias {
  field: string;
  operator?: DslOperator;
}

/** Aliases normalized by the parser; the registry itself stores canonical names only. */
export const DSL_ALIASES: Readonly<Record<string, DslAlias>> = {
  alt: { field: "caption", },
  sender: { field: "author", },
  updated: { field: "edited", },
  "linked-to": { field: "belongs-to", },
  character: { field: "participant", },
  before: { field: "created", operator: "lt", },
  after: { field: "created", operator: "gt", },
};
