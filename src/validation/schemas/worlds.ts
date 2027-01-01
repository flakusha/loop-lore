// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World route validation schemas.
 */

import { t, } from "elysia";
import { Id, Name, WorldKindSchema, WorldVisibilitySchema, } from "./primitives";

// ── World routes ───────────────────────────────────────────

/** Opt-in flag: boolean or 0/1 (normalized to 0/1 by the handler). */
const Flag = t.Union([t.Boolean(), t.Integer({ minimum: 0, maximum: 1, },),],);

/** Create-side item-generation approval enum. */
const ItemGenerationApprovalSchema = t.Union([
  t.Literal("review_queue",),
  t.Literal("auto_approve",),
],);

/** Default-free update-side item-generation approval enum. */
const ItemGenerationApprovalUpdate = t.Union([
  t.Literal("review_queue",),
  t.Literal("auto_approve",),
],);

export const WorldCreateBody = t.Object({
  name: Name,
  description: t.Optional(t.String(),),
  lore: t.Optional(t.String(),),
  systemPrompt: t.Optional(t.String(),),
  locationCount: t.Optional(t.Numeric({ minimum: 0, },),),
  kind: t.Optional(WorldKindSchema,),
  visibility: t.Optional(WorldVisibilitySchema,),
  itemGenerationApproval: t.Optional(ItemGenerationApprovalSchema,),
  rpgEnabled: t.Optional(Flag,),
  rpgDice: t.Optional(Flag,),
  rpgChecks: t.Optional(Flag,),
  rpgCombat: t.Optional(Flag,),
  rpgXp: t.Optional(Flag,),
  rpgLoot: t.Optional(Flag,),
  rpgEconomy: t.Optional(Flag,),
  rpgTrading: t.Optional(Flag,),
  rpgTheft: t.Optional(Flag,),
  rpgQuests: t.Optional(Flag,),
  rpgSkills: t.Optional(Flag,),
},);

/**
 * Default-free `kind` for UPDATE bodies.
 *
 * `t.UnionEnum` bakes `default` into the compiled schema (its first member),
 * so Elysia's parse force-set an omitted `kind` to "rpg" — the handler's
 * `body.kind != null` guard could never see it as absent, and every partial
 * update silently reset the column. A plain literal union carries no default
 * (same remedy as `EntityScopeUpdateSchema` in ./entities.ts).
 */
const WorldKindUpdate = t.Union([t.Literal("rpg",), t.Literal("chat",),],);


/** Default-free `visibility` for UPDATE bodies — see {@link WorldKindUpdate}. */
const WorldVisibilityUpdate = t.Union([
  t.Literal("public",),
  t.Literal("unlisted",),
  t.Literal("private",),
],);

export const WorldUpdateBody = t.Object({
  name: t.Optional(Name,),
  description: t.Optional(t.String(),),
  lore: t.Optional(t.String(),),
  systemPrompt: t.Optional(t.Union([t.String(), t.Null(),],),),
  kind: t.Optional(WorldKindUpdate,),
  visibility: t.Optional(WorldVisibilityUpdate,),
  // 073: per-world LLM item-generation approval mode. Default-free literal
  // union (see WorldKindUpdate): a baked default would reset the column on
  // every partial update that omits it.
  itemGenerationApproval: t.Optional(ItemGenerationApprovalUpdate,),
  rpgEnabled: t.Optional(Flag,),
  rpgDice: t.Optional(Flag,),
  rpgChecks: t.Optional(Flag,),
  rpgCombat: t.Optional(Flag,),
  rpgXp: t.Optional(Flag,),
  rpgLoot: t.Optional(Flag,),
  rpgEconomy: t.Optional(Flag,),
  rpgTrading: t.Optional(Flag,),
  rpgTheft: t.Optional(Flag,),
  rpgQuests: t.Optional(Flag,),
  rpgSkills: t.Optional(Flag,),
  // Per-world prompt-budget context-share ratio (theme-4 AC5). Bounds mirror
  // PROMPT_RATIO_BOUNDS; the handler validates again before writing.
  promptBudgetRatio: t.Optional(t.Number({ minimum: 0.25, maximum: 4, },),),
  // Autonomy pacing override blob (TASK-autonomy-config-surface). A JSON
  // object, a raw JSON string, or null to clear the world layer.
  autonomyConfig: t.Optional(t.Union([t.Record(t.String(), t.Unknown(),), t.String(), t.Null(),],),),
}, {
  // TASK-031: pass unknown keys through instead of silently stripping them
  // so the character/world boundary guard can reject misdirected
  // character-owned fields with 422 (the handler still writes only declared
  // fields).
  additionalProperties: true,
},);

export const WorldIdParams = t.Object({
  id: Id,
},);
