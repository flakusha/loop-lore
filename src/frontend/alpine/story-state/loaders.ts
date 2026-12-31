// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Story-state data loaders.
 *
 * Backend-fetching methods for the story-state component: chat detail, story
 * turns, world quests, location/world state and participants. Extracted so
 * `story-state.ts` stays under the 250L file-size guard. These use `this` and
 * are spread into the component record, so they read and write component state
 * directly.
 */

import { jsonParseOr, } from "../json";
import {
  fetchChatDetail,
  fetchLocationState,
  fetchNpcsAt,
  fetchParticipants,
  fetchQuests,
  fetchStoryTurns,
  fetchWorldName,
} from "./api";
import { mapParticipants, summarizeTurns, } from "./derived";
import {
  DEFAULT_QUALITY_THRESHOLDS,
  STORY_TURN_STRATEGIES,
} from "./types";
import type {
  StoryChatDetail,
  StoryConfigDraft,
  StoryQualityThresholds,
  StoryStateComponent,
} from "./types";

/** @param value - unknown gm_config threshold value */
function thresholdOr(value: unknown, fallback: number,): number {
  return typeof value === "number" && Number.isFinite(value,) ? value : fallback;
}

/**
 * Seed the configure draft from a chat detail row: turn_strategy/max_turns
 * columns plus gm_config.qualityThresholds over the documented defaults.
 * @param chat - chat detail row
 * @returns the form draft
 */
export function seedStoryConfig(chat: StoryChatDetail,): StoryConfigDraft {
  const gmConfig = jsonParseOr<{
    qualityThresholds?: Partial<Record<string, unknown>>;
  }>(chat.gm_config ?? "{}", {},);

  const raw = gmConfig.qualityThresholds ?? {};
  const thresholds: StoryQualityThresholds = {
    accept: thresholdOr(raw.accept, DEFAULT_QUALITY_THRESHOLDS.accept,),
    regenerate: thresholdOr(raw.regenerate, DEFAULT_QUALITY_THRESHOLDS.regenerate,),
    escalate: thresholdOr(raw.escalate, DEFAULT_QUALITY_THRESHOLDS.escalate,),
    maxRegenerations: thresholdOr(raw.maxRegenerations, DEFAULT_QUALITY_THRESHOLDS.maxRegenerations,),
  };

  const strategy = chat.turn_strategy && STORY_TURN_STRATEGIES.includes(chat.turn_strategy as never,)
    ? chat.turn_strategy
    : "round_robin";

  return {
    turnStrategy: strategy,
    maxTurns: typeof chat.max_turns === "number" && Number.isFinite(chat.max_turns,) ? chat.max_turns : null,
    qualityThresholds: thresholds,
  };
}

/**
 * Build the POST /story/configure body from the draft. Only the four known
 * threshold keys are sent; every other draft key passes through verbatim.
 * @param draft - configure-form draft
 * @returns the request body
 */
export function buildStoryConfigPayload(draft: StoryConfigDraft,): {
  turnStrategy: string;
  // Omitted (not null) when unset: the route schema rejects null, and an
  // omitted maxTurns is exactly what nulls the stored column server-side.
  maxTurns?: number;
  qualityThresholds: StoryQualityThresholds;
} {
  const t = draft.qualityThresholds;
  return {
    turnStrategy: draft.turnStrategy,
    ...(draft.maxTurns === null ? {} : { maxTurns: draft.maxTurns, }),
    qualityThresholds: {
      accept: t.accept,
      regenerate: t.regenerate,
      escalate: t.escalate,
      maxRegenerations: t.maxRegenerations,
    },
  };
}

/** Backend loaders for the story-state component (bound via `this`). */
export const loaders = {
  /**
   * @param {StoryStateComponent} this
   * @returns {Promise<void>}
   */
  async _loadChat(this: StoryStateComponent,): Promise<void> {
    const chatId = this.chatId;
    if (!chatId) { return; }
    const token = this._refreshToken;
    const chat = await fetchChatDetail(chatId,);
    // A newer refresh (chat switch) supersedes this read.
    if (!chat || this._refreshToken !== token) { return; }
    const gmConfig = jsonParseOr<{ storyMode?: boolean }>(chat.gm_config ?? "{}", {},);
    this.isStoryMode = chat.mode === "story" || gmConfig.storyMode === true;
    this._worldId = chat.world_id ?? null;
    this._locationId = chat.current_location_id ?? null;
    this.storyConfig = seedStoryConfig(chat,);
    if (chat.world_id) {
      const worldName = await fetchWorldName(chat.world_id,);
      if (this._refreshToken !== token) { return; }
      this.worldName = worldName;
    }
  },

  /**
   * @param {StoryStateComponent} this
   * @returns {Promise<void>}
   */
  async _loadTurns(this: StoryStateComponent,): Promise<void> {
    if (!this.chatId) { return; }
    const token = this._refreshToken;
    const summary = summarizeTurns(await fetchStoryTurns(this.chatId,),);
    if (this._refreshToken !== token) { return; }
    this.turnMeta = summary.turnMeta;
    this.turnNumber = summary.turnNumber;
    this.promptSent = summary.promptSent;
    this.running = summary.running;
    this.banners = summary.banners;
  },

  /**
   * @param {StoryStateComponent} this
   * @returns {Promise<void>}
   */
  async _loadQuests(this: StoryStateComponent,): Promise<void> {
    const worldId = this._worldId;
    if (!worldId) { return; }
    const token = this._refreshToken;
    const quests = await fetchQuests(worldId,);
    if (this._refreshToken !== token) { return; }
    this.quests = quests;
  },

  /**
   * @param {StoryStateComponent} this
   * @returns {Promise<void>}
   */
  async _loadWorldState(this: StoryStateComponent,): Promise<void> {
    const locationId = this._locationId;
    const worldId = this._worldId;
    if (!locationId) { return; }
    const token = this._refreshToken;
    // Location state (time/weather/atmosphere) — best-effort, tolerate shape drift.
    const state = await fetchLocationState(locationId,);
    if (this._refreshToken !== token) { return; }
    if (state) {
      this.worldState.timeOfDay = state.timeOfDay;
      this.worldState.weather = state.weather;
      this.worldState.atmosphere = state.atmosphere;
      this.worldState.description = state.description;
    }

    // NPCs present at the current location.
    if (worldId) {
      const npcs = await fetchNpcsAt(worldId, locationId,);
      if (this._refreshToken !== token) { return; }
      if (npcs) { this.worldState.npcs = npcs; }
    }
  },

  /**
   * @param {StoryStateComponent} this
   * @returns {Promise<void>}
   */
  async _loadParticipants(this: StoryStateComponent,): Promise<void> {
    const chatId = this.chatId;
    if (!chatId) { return; }
    const token = this._refreshToken;
    const participants = await fetchParticipants(chatId,);
    if (!participants || this._refreshToken !== token) { return; }
    const mapped = mapParticipants(participants,);
    this.actors = mapped.actors;
    this.nextActorName = mapped.nextActorName;
  },
};
