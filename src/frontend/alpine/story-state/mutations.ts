// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Story-state mutation methods (world-states CRUD, NPC-state GET/PUT with
 * optimistic update, story turn by-id lookup).
 *
 * Spread into the story-state component record alongside `loaders`; methods
 * use `this` and write component state directly. Deterministic helpers are
 * exported for colocated tests.
 */

import { parseIntOr, } from "../../utils/parse-number";
import { apiFetch, } from "../htmx";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";
import { fetchNpcState, putNpcState, } from "./npc-state-api";
import type {
  NpcStateDraft,
  NpcStatePatch,
  StoryStateComponent,
  LocationStateDraft,
  StoryWorldState,
} from "./types";
import { createWorldState, fetchWorldStates, } from "./world-states-api";

import { safeResponseJson, } from "../../../utils";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { clearStoryTurnCacheEntry, fetchStoryTurnById, } from "./turn-by-id-api";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Story-state mutation methods (world-states CRUD, NPC-state GET/PUT with
 * optimistic update, story turn by-id lookup).
 *
 * Spread into the story-state component record alongside `loaders`; methods
 * use `this` and write component state directly. Deterministic helpers are
 * exported for colocated tests.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { type LocationStatePatch, putLocationState, } from "./api";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Story-state mutation methods (world-states CRUD, NPC-state GET/PUT with
 * optimistic update, story turn by-id lookup).
 *
 * Spread into the story-state component record alongside `loaders`; methods
 * use `this` and write component state directly. Deterministic helpers are
 * exported for colocated tests.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Story-state mutation methods (world-states CRUD, NPC-state GET/PUT with
 * optimistic update, story turn by-id lookup).
 *
 * Spread into the story-state component record alongside `loaders`; methods
 * use `this` and write component state directly. Deterministic helpers are
 * exported for colocated tests.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Story-state mutation methods (world-states CRUD, NPC-state GET/PUT with
 * optimistic update, story turn by-id lookup).
 *
 * Spread into the story-state component record alongside `loaders`; methods
 * use `this` and write component state directly. Deterministic helpers are
 * exported for colocated tests.
 */

const log = rootLog.child({ module: "story-state", },);

/** Roles allowed to manage world state (mirrors the backend owner/GM gate). */
const MANAGER_ROLES = new Set(["admin", "solo",],);

/**
 * Build the PUT patch from the string-typed form draft. Only non-empty,
 * changed fields are included (backend schema requires minProperties: 1).
 * @param draft
 * @param current current committed values, so unchanged fields are omitted
 * @returns {NpcStatePatch} empty when nothing changed or nothing parses
 */
export function npcPatchFromDraft(
  draft: NpcStateDraft,
  current: { health: number; mentalState: string; locationId: string | null },
): NpcStatePatch {
  const patch: NpcStatePatch = {};
  const health = parseIntOr(draft.health, Number.NaN,);
  if (draft.health !== "" && Number.isFinite(health,) && health !== current.health) {
    patch.health = health;
  }

  const mentalState = draft.mentalState.trim();
  if (mentalState !== "" && mentalState !== current.mentalState) {
    patch.mentalState = mentalState;
  }

  const locationId = draft.locationId.trim();
  if (locationId !== "" && locationId !== (current.locationId ?? "")) {
    patch.locationId = locationId;
  }

  return patch;
}

/**
 * Build the PUT patch from the location-state form draft. Only changed fields
 * are included (backend schema requires minProperties: 1); an emptied field is
 * sent as "" so it can be cleared.
 * @param draft
 * @param current committed values
 * @returns {LocationStatePatch} empty when nothing changed
 */
export function locationPatchFromDraft(
  draft: LocationStateDraft,
  current: Pick<StoryWorldState, "timeOfDay" | "weather" | "atmosphere" | "description">,
): LocationStatePatch {
  const patch: LocationStatePatch = {};
  if (draft.timeOfDay !== (current.timeOfDay ?? "")) { patch.time_of_day = draft.timeOfDay; }
  if (draft.weather !== (current.weather ?? "")) { patch.weather = draft.weather; }
  if (draft.atmosphere !== (current.atmosphere ?? "")) { patch.atmosphere = draft.atmosphere; }
  if (draft.description !== (current.description ?? "")) {
    patch.description_override = draft.description;
  }

  return patch;
}
/** Backend mutation methods for the story-state component (bound via `this`). */
export const mutations = {
  /**
   * Accept an offered quest, optionally binding an assignee actor.
   * @param {StoryStateComponent} this
   * @param questId
   * @param assigneeActorId
   * @returns {Promise<void>}
   */
  async acceptQuest(this: StoryStateComponent, questId: string, assigneeActorId?: string,): Promise<void> {
    try {
      const res = await apiFetch(`/api/v1/quests/${questId}/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(assigneeActorId ? { assigneeActorId, } : {},),
      },);

      if (res.ok) {
        await this._loadQuests();
        this.notify("Quest accepted",);
      } else {
        this.notify("Quest acceptance failed", "error",);
      }
    } catch (error) {
      log.warn("Quest acceptance failed", { questId, error, },);
      this.notify("Quest acceptance failed", "error",);
    }
  },

  /**
   * True when the viewer may create world states (owner/GM gate, best-effort
   * mirror of the backend `can(userRole, "admin.world") || owner` check).
   * @param {StoryStateComponent} this
   * @returns {boolean}
   */
  canManageWorld(this: StoryStateComponent,): boolean {
    try {
      const alpine = (globalThis as { Alpine?: { store: (n: string,) => Record<string, unknown> } }).Alpine;
      const role = alpine?.store("ui",)?.userRole as string | undefined;
      return role !== undefined && MANAGER_ROLES.has(role,);
    } catch {
      return false;
    }
  },

  /**
   * Load the world-states page for the story's world.
   * @param {StoryStateComponent} this
   * @returns {Promise<void>}
   */
  async loadWorldStates(this: StoryStateComponent,): Promise<void> {
    const worldId = this._worldId;
    if (!worldId) { return; }
    const page = await fetchWorldStates(worldId,);
    this.worldStates = page.data;
    this.worldStatesTotal = page.total;
  },

  /**
   * Create a world-state snapshot from the form description, then refresh
   * the list.
   * @param {StoryStateComponent} this
   * @param description
   * @returns {Promise<void>}
   */
  async addWorldState(this: StoryStateComponent, description: string,): Promise<void> {
    const worldId = this._worldId;
    const trimmed = description.trim();
    if (!worldId || !trimmed) { return; }
    const id = await createWorldState(worldId, { description: trimmed, },);
    if (id === null) {
      this.notify("World state creation failed", "error",);
      return;
    }

    await this.loadWorldStates();
    this.notify("World state created",);
  },

  /**
   * Load one NPC's story state and seed the edit draft.
   * @param {StoryStateComponent} this
   * @param actorId
   * @returns {Promise<void>}
   */
  async loadNpcState(this: StoryStateComponent, actorId: string,): Promise<void> {
    const worldId = this._worldId;
    if (!worldId) { return; }
    const row = await fetchNpcState(worldId, actorId,);
    this.npcState = row;
    this.npcStateActorId = row ? actorId : null;
    this.npcDraft = {
      health: row ? String(row.health,) : "",
      mentalState: row?.mental_state ?? "",
      locationId: row?.location_id ?? "",
    };
  },

  /**
   * Save the NPC-state draft optimistically: apply the parsed patch to the
   * visible row immediately and revert to the server-written row on failure.
   * @param {StoryStateComponent} this
   * @returns {Promise<void>}
   */
  async saveNpcState(this: StoryStateComponent,): Promise<void> {
    const worldId = this._worldId;
    const actorId = this.npcStateActorId;
    const before = this.npcState;
    if (!worldId || !actorId || !before) { return; }

    const patch = npcPatchFromDraft(this.npcDraft, {
      health: before.health,
      mentalState: before.mental_state,
      locationId: before.location_id,
    },);

    if (Object.keys(patch,).length === 0) { return; }

    // Optimistic: mirror the patch onto the visible row before the round-trip.
    this.npcState = {
      ...before,
      ...(patch.health !== undefined ? { health: patch.health, } : {}),
      ...(patch.mentalState !== undefined ? { mental_state: patch.mentalState, } : {}),
      ...(patch.locationId !== undefined ? { location_id: patch.locationId, } : {}),
    };

    const written = await putNpcState(worldId, actorId, patch,);
    if (written === null) {
      this.npcState = before;
      this.notify("NPC state update failed", "error",);
      return;
    }

    this.npcState = written;
    this.notify("NPC state updated",);
  },

  /**
   * Open the inline location-state edit form, seeded from the visible state.
   * @param {StoryStateComponent} this
   * @returns {void}
   */
  startLocationEdit(this: StoryStateComponent,): void {
    const s = this.worldState;
    this.locationDraft = {
      timeOfDay: s.timeOfDay ?? "",
      weather: s.weather ?? "",
      atmosphere: s.atmosphere ?? "",
      description: s.description ?? "",
    };

    this.locationEditing = true;
  },

  /**
   * Close the inline location-state edit form without saving.
   * @param {StoryStateComponent} this
   * @returns {void}
   */
  cancelLocationEdit(this: StoryStateComponent,): void {
    this.locationEditing = false;
  },

  /**
   * PUT changed location-state fields; toast and close the form on success.
   * @param {StoryStateComponent} this
   * @returns {Promise<void>}
   */
  async saveLocationState(this: StoryStateComponent,): Promise<void> {
    const locationId = this._locationId;
    if (!locationId || this.locationSaving) { return; }
    const patch = locationPatchFromDraft(this.locationDraft, this.worldState,);
    if (Object.keys(patch,).length === 0) {
      this.locationEditing = false;
      return;
    }

    this.locationSaving = true;
    try {
      const written = await putLocationState(locationId, patch,);
      if (written === null) {
        this.notify("Location state update failed", "error",);
        return;
      }

      this.worldState.timeOfDay = written.timeOfDay;
      this.worldState.weather = written.weather;
      this.worldState.atmosphere = written.atmosphere;
      this.worldState.description = written.description;
      this.locationEditing = false;
      this.notify("Location state updated",);
    } finally {
      this.locationSaving = false;
    }
  },

  /**
   * Load a story turn by id into the detail view (cached per chatId+turnId).
   * @param {StoryStateComponent} this
   * @param turnId
   * @returns {Promise<void>}
   */
  async loadStoryTurn(this: StoryStateComponent, turnId: string,): Promise<void> {
    const chatId = this.chatId;
    if (!chatId || !turnId.trim()) { return; }
    this.turnDetailLoading = true;
    try {
      const turn = await fetchStoryTurnById(chatId, turnId.trim(),);
      if (turn === null) {
        this.notify("Story turn not found", "error",);
        return;
      }

      this.turnDetail = turn;
    } finally {
      this.turnDetailLoading = false;
    }
  },

  /**
   * Resolve the displayed escalated turn: accept as-is or discard (mark failed).
   * @param {StoryStateComponent} this
   * @param action
   * @returns {Promise<void>}
   */
  async resolveEscalatedTurn(
    this: StoryStateComponent,
    action: "accept" | "discard",
  ): Promise<void> {
    const chatId = this.chatId;
    const turn = this.turnDetail;
    if (!chatId || !turn || turn.status !== "escalated" || this.turnResolving) { return; }
    this.turnResolving = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/story/escalation/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ turnId: turn.id, action, },),
      },);

      if (!res.ok) {
        this.notify("Story turn resolution failed", "error",);
        return;
      }

      const body = await safeResponseJson(res,) as { status?: string } | null;
      if (!body?.status) {
        this.notify("Story turn resolution failed", "error",);
        return;
      }

      this.turnDetail = { ...turn, status: body.status, };
      clearStoryTurnCacheEntry(chatId, turn.id,);
      this.notify("Story turn updated",);
    } catch {
      this.notify("Story turn resolution failed", "error",);
    } finally {
      this.turnResolving = false;
    }
  },
};
