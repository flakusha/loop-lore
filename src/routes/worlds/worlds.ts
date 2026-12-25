// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type ExpressionBuilder, type Kysely, sql, } from "kysely";
import { assertNoCrossBoundaryWrite, } from "../../characters/world-boundary";
import { PROMPT_RATIO_BOUNDS, } from "../../config/sections/prompt";
import {
  DifficultyReroll,
  DifficultyState,
  ItemGenerationApproval,
  PublicationStatus,
  WorldKind,
  WorldVisibility,
} from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { escapeLike, } from "../../search/query";
import { WorldStateService, } from "../../story/world-state";
import { can, } from "../../users/permissions";
import { uid, } from "../../utils";
import { unauthorized, } from "../../validation/middleware";
import {
  HttpStatus,
  jsonCreated,
  jsonError,
  jsonPaginated,
  jsonResponse,
} from "../http-utils";
import { requireWorldAccess, requireWorldOwner, } from "./access";
import { autonomyUpdate, } from "./autonomy-config";
import { applyRpgUpdates, rpgCreateFlags, } from "./world-rpg-flags";

/**
 * @param database
 * @param page
 * @param pageSize
 * @param userId
 * @param userRole
 * @param q
 * @returns {Promise<Response>}
 */
export async function handleListWorlds(
  database: Kysely<DB>,
  page: number,
  pageSize: number,
  userId: string | null,
  userRole: string | null,
  q?: string,
) {
  const offset = (page - 1) * pageSize;

  // Worlds visible to the user: owned, public, or joined (world member).
  const memberWorldIds: string[] = [];
  if (userId) {
    const rows = await database
      .selectFrom("world_members",)
      .select("world_id",)
      .where("actor_id", "=", userId,)
      .execute();

    for (const row of rows) {
      memberWorldIds.push(row.world_id,);
    }
  }

  let countQuery = database.selectFrom("worlds",).select(database.fn.countAll<number>().as("total",),);
  let listQuery = database.selectFrom("worlds",).selectAll();

  if (userId) {
    const visible = (eb: ExpressionBuilder<DB, "worlds">,) =>
      eb.or([
        eb("owner_id", "=", userId,),
        eb("visibility", "=", WorldVisibility.Public,),
        ...(memberWorldIds.length > 0 ? [eb("id", "in", memberWorldIds,),] : []),
      ],);

    countQuery = countQuery.where(visible,);
    listQuery = listQuery.where(visible,);
  } else if (can(userRole, "world.view",)) {
    // Guest tier: an account-less visitor on the guest-enabled list route
    // sees PUBLIC worlds only — the same arm `requireWorldAccess` admits on
    // the detail route. Gated on the guest role so a null id WITHOUT the
    // tier (derive denied the request, bare test double) matches nothing —
    // no account-less enumeration, mirroring the chat list's public arm.
    countQuery = countQuery.where("visibility", "=", WorldVisibility.Public,);
    listQuery = listQuery.where("visibility", "=", WorldVisibility.Public,);
  } else {
    // No identity and no guest tier: the derive denied this request —
    // return an empty page rather than the public catalog.
    return jsonPaginated({ data: [], total: 0, page, pageSize, },);
  }

  const trimmedQ = q?.trim() ?? "";
  if (trimmedQ) {
    const like = `%${escapeLike(trimmedQ,)}%`;
    countQuery = countQuery.where(sql<boolean>`name like ${like} escape '\\'`,);
    listQuery = listQuery.where(sql<boolean>`name like ${like} escape '\\'`,);
  }

  const countResult = await countQuery.executeTakeFirst();
  const total = countResult?.total ?? 0;
  const worlds = await listQuery.orderBy("name", "asc",).limit(pageSize,).offset(offset,).execute();
  return jsonPaginated({ data: worlds, total, page, pageSize, },);
}

/**
 * @param database
 * @param body
 * @param userId
 * @returns {Promise<Response>}
 */
export async function handleCreateWorld(database: Kysely<DB>, body: Record<string, unknown>, userId: string | null,) {
  if (!userId) { return unauthorized(); }

  const name = body.name as string | undefined;
  if (!name) { return jsonError({ message: "name is required", status: HttpStatus.BadRequest, },); }

  const id = uid();
  const rpgFlags = rpgCreateFlags(body,);
  await database
    .insertInto("worlds",)
    .values({
      id,
      owner_id: userId,
      name,
      description: (body.description as string | undefined) ?? null,
      lore: (body.lore as string | undefined) ?? null,
      system_prompt: (body.systemPrompt as string | undefined) ?? null,
      publication_status: PublicationStatus.Draft,
      kind: (body.kind as WorldKind | undefined) ?? WorldKind.Rpg,
      visibility: (body.visibility as WorldVisibility | undefined) ?? WorldVisibility.Private,
      scan_depth: 100,
      token_budget: 2000,
      difficulty_modifier: 1,
      difficulty_reroll: DifficultyReroll.None,
      difficulty_state: DifficultyState.Normal,
      item_generation_approval: (body.itemGenerationApproval as ItemGenerationApproval | undefined) ??
        ItemGenerationApproval.ReviewQueue,
      ...rpgFlags,
    },)
    .execute();

  return jsonCreated({ id, },);
}

/**
 * @param database
 * @param worldId
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleGetWorld(
  database: Kysely<DB>,
  worldId: string,
  userId: string | null,
  userRole: string | null,
) {
  // Read-only route: the synthetic guest tier (auth.guestAccess) may read
  // PUBLIC worlds here — and only here.
  const worldErr = await requireWorldAccess(database, worldId, userId, userRole, { allowGuest: true, },);
  if (worldErr) { return worldErr; }
  const world = await database.selectFrom("worlds",).selectAll().where("id", "=", worldId,).executeTakeFirst();
  return jsonResponse(world,);
}

/**
 * @param database
 * @param worldId
 * @param body
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleUpdateWorld(
  database: Kysely<DB>,
  worldId: string,
  body: Record<string, unknown>,
  userId: string | null,
  userRole: string | null,
) {
  const worldErr = await requireWorldOwner(database, worldId, userId, userRole,);
  if (worldErr) { return worldErr; }

  // TASK-031: character/world boundary. A body carrying character-owned
  // fields is misdirected (the handler would silently drop them) - reject
  // it and point the client at the character API instead.
  const boundary = assertNoCrossBoundaryWrite("world", Object.keys(body,),);
  if (!boundary.ok) {
    return jsonError({ message: boundary.error.message, status: HttpStatus.UnprocessableEntity, },);
  }

  const updates: Record<string, unknown> = {};
  if (body.name != null) { updates.name = body.name; }
  if (body.description != null) { updates.description = body.description; }
  if (body.lore != null) { updates.lore = body.lore; }
  if (body.systemPrompt !== undefined) { updates.system_prompt = body.systemPrompt ?? null; }
  if (body.scanDepth != null) { updates.scan_depth = body.scanDepth; }
  if (body.tokenBudget != null) { updates.token_budget = body.tokenBudget; }
  // Per-world context-share ratio (theme-4 AC5): scales the prompt lore/memory
  // budgets. Validated bounds here mirror `PROMPT_RATIO_BOUNDS`; clampPromptRatio
  // re-clamps defensively at read time.
  if (body.promptBudgetRatio != null) {
    const ratio = Number(body.promptBudgetRatio,);
    if (!Number.isFinite(ratio,) || ratio < PROMPT_RATIO_BOUNDS.min || ratio > PROMPT_RATIO_BOUNDS.max) {
      return jsonError({
        message: `promptBudgetRatio must be a number between ${PROMPT_RATIO_BOUNDS.min} and ${PROMPT_RATIO_BOUNDS.max}`,
        status: HttpStatus.UnprocessableEntity,
      },);
    }

    updates.prompt_budget_ratio = ratio;
  }

  if (body.difficultyModifier != null) { updates.difficulty_modifier = body.difficultyModifier; }
  if (body.difficultyReroll != null) { updates.difficulty_reroll = body.difficultyReroll; }
  // Per-world LLM item-generation approval mode (073). Enum-guarded here so
  // an unknown value is a 422 rather than a silent write.
  if (body.itemGenerationApproval != null) {
    const approvalMode = body.itemGenerationApproval;
    if (
      approvalMode !== ItemGenerationApproval.ReviewQueue &&
      approvalMode !== ItemGenerationApproval.AutoApprove
    ) {
      return jsonError({
        message: "itemGenerationApproval must be one of: review_queue, auto_approve",
        status: HttpStatus.UnprocessableEntity,
      },);
    }

    updates.item_generation_approval = approvalMode;
  }

  if (body.difficultyState != null) { updates.difficulty_state = body.difficultyState; }
  if (body.kind != null) { updates.kind = body.kind; }
  if (body.visibility != null) { updates.visibility = body.visibility; }
  // Autonomy pacing override (TASK-autonomy-config-surface).
  const autonomy = autonomyUpdate(body.autonomyConfig,);
  if (!autonomy.ok) { return autonomy.error; }
  if (autonomy.value !== undefined) { updates.autonomy_config = autonomy.value; }
  // Master switch arms every mechanic; per-mechanic flags after it refine
  // the result, so one request can enable RPG and opt a mechanic back out.
  applyRpgUpdates(body, updates,);
  updates.updated_at = new Date().toISOString();

  await database.updateTable("worlds",).set(updates,).where("id", "=", worldId,).execute();
  return jsonResponse({ ok: true, },);
}

/**
 * @param database
 * @param worldId
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleInitializeStates(
  database: Kysely<DB>,
  worldId: string,
  userId: string | null,
  userRole: string | null,
) {
  const worldErr = await requireWorldOwner(database, worldId, userId, userRole,);
  if (worldErr) { return worldErr; }

  const state = new WorldStateService(database,);
  const locationsCreated = await state.initializeLocationStates(worldId,);
  const npcsCreated = await state.initializeNpcStates(worldId,);

  return jsonResponse({ ok: true, locations_initialized: locationsCreated, npcs_initialized: npcsCreated, },);
}
