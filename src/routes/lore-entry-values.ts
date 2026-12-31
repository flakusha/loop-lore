// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Lore-entry 084 field handling shared by the world and actor lore entity
 * routes: value transforms for the create/update pipeline and a write guard
 * that rejects invalid reveal-condition JSON server-side (the lorebook UI
 * relies on this for validation feedback).
 *
 * Column semantics (084_lore_reveal_condition_timeline_rarity):
 *   - reveal_condition: JSON text; NULL/blank = not secret. Evaluated by
 *     `src/assistant/lore/reveal-condition.ts` at prompt time — fail closed.
 *   - timeline_id: nullable timeline slug; NULL = every timeline.
 *   - rarity: canonical ItemRarity tier; unknown input falls back to
 *     'common' (rarity-weight treats unknown tiers as weight 1).
 */
import { parseRevealCondition, } from "../assistant/lore/reveal-condition";
import { ItemRarity, } from "../db/enums";
import { jsonStringifyOr, } from "../utils";
import type { EntityConfig, } from "./entity-routes";
import { HttpStatus, type HttpStatusCode, } from "./http-utils";

/**
 * Normalize a `revealCondition` API value to the stored JSON text.
 * Strings pass through untouched (never double-encoded); objects and other
 * JSON values are serialized.
 * @param value - API input (string or object form).
 * @returns The value to persist in `reveal_condition`.
 */
export function revealConditionValue(value: unknown,): unknown {
  return typeof value === "string" ? value : jsonStringifyOr(value,);
}

/**
 * Normalize a `rarity` API value to the canonical ItemRarity scale.
 * @param value - API input.
 * @returns The recognized tier, or 'common' for unknown/null-ish input.
 */
export function rarityValue(value: unknown,): unknown {
  return Object.values(ItemRarity,).some((r,) => r === value) ? value : ItemRarity.Common;
}

/** Result of {@link validateRevealConditionWrite} (EntityConfig writeGuard shape). */
export type RevealConditionWriteResult =
  | { ok: true }
  | { ok: false; status: HttpStatusCode; message: string };

/**
 * Validate a lore-entry write body's `revealCondition` server-side.
 * Accepts the same string/object forms as {@link revealConditionValue} and
 * rejects values that do not parse into a valid reveal-condition tree —
 * the lore section fails closed on such rows, so a typo would silently
 * hide the secret forever. An empty/whitespace-only string clears the
 * condition (column semantics: NULL/blank = not secret), matching what a
 * null/omitted field expresses on create.
 * @param body - create/update body (may omit revealCondition).
 * @returns ok, or a 400-ready rejection naming the field.
 */
export function validateRevealConditionWrite(body: Record<string, unknown>,): RevealConditionWriteResult {
  const raw = body["revealCondition"];
  if (raw == null) { return { ok: true, }; }
  if (typeof raw === "string" && raw.trim() === "") { return { ok: true, }; } // blank = not secret: a valid clear
  const normalized = revealConditionValue(raw,);
  if (typeof normalized !== "string") {
    return { ok: false, status: HttpStatus.BadRequest, message: "revealCondition must be a JSON object or string", };
  }

  if (parseRevealCondition(normalized,) !== null) { return { ok: true, }; }
  return {
    ok: false,
    status: HttpStatus.BadRequest,
    message: "revealCondition is not valid reveal-condition JSON (keywords/event/all/any)",
  };
}

/**
 * Build the shared lore-entry `EntityConfig` used by both the actor and
 * world lore routes: identical ordering, field mappings, JSON fields,
 * value transforms, reveal-condition write guard, defaults and required
 * fields. Only the parent/table/ownership wiring differs per surface
 * (plus actor-only `worldId` mapping and the world's ownership check).
 * @param args - per-surface wiring
 * @param args.parentPrefix
 * @param args.parentParam
 * @param args.tableName
 * @param args.parentFk
 * @param args.ownershipTable
 * @param args.ownershipFkColumn
 * @param args.extraFieldMappings - surface-only field mappings (e.g. actor `worldId`)
 * @param args.checkOwnership - custom ownership check (world surface only)
 * @returns the entity config to pass to `createEntityRoutes`
 */
export function loreEntryConfig(args: {
  parentPrefix: string;
  parentParam: string;
  tableName: string;
  parentFk: string;
  ownershipTable: string;
  ownershipFkColumn: string;
  extraFieldMappings?: Record<string, string>;
  checkOwnership?: EntityConfig["checkOwnership"];
},): EntityConfig {
  return {
    parentPrefix: args.parentPrefix,
    parentParam: args.parentParam,
    entityPath: "lore-entries",
    entityName: "Lore entry",
    tableName: args.tableName,
    parentFk: args.parentFk,
    ownershipTable: args.ownershipTable,
    ownershipFkColumn: args.ownershipFkColumn,
    orderBy: [
      { column: "sort_order", dir: "asc", },
      { column: "insertion_order", dir: "asc", },
    ],
    fieldMappings: {
      name: "name",
      content: "content",
      keys: "keys",
      secondaryKeys: "secondary_keys",
      selective: "selective",
      caseSensitive: "case_sensitive",
      enabled: "enabled",
      constant: "constant",
      position: "position",
      insertionOrder: "insertion_order",
      priority: "priority",
      comment: "comment",
      sortOrder: "sort_order",
      audienceScope: "audience_scope",
      ...args.extraFieldMappings,
      revealCondition: "reveal_condition",
      timelineId: "timeline_id",
      rarity: "rarity",
    },
    jsonFields: ["keys", "secondary_keys", "audience_scope",],
    valueTransforms: {
      revealCondition: revealConditionValue,
      rarity: rarityValue,
    },
    // Reject invalid reveal-condition JSON before it reaches the DB (see
    // {@link validateRevealConditionWrite} for the fail-closed rationale).
    writeGuard: async ({ body, },) => validateRevealConditionWrite(body,),
    defaults: {
      selective: 0,
      caseSensitive: 0,
      enabled: "enabled",
      constant: 0,
      position: "before_char",
      insertionOrder: 100,
      priority: 100,
      sortOrder: 0,
    },
    createRequired: ["content",],
    markdown: (row,) => "## " + String(row["name"] ?? "Lore entry",) + "\n\n" + String(row["content"] ?? "",),
    ...(args.checkOwnership ? { checkOwnership: args.checkOwnership, } : {}),
  };
}
