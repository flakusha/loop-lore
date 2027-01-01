// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 278
// Cohesive Alpine story-mode component: read model, derived state and
// control actions share one registered component instance.
/**
 * Story State — Alpine component for the story-mode chat view.
 *
 * Loads the story-mode read model for the active chat: story turns (next
 * actor, quality scores, GM prompt), world quests (progress), world state
 * (location time/weather, NPCs present) and participants (turn order). Exposes
 * derived state (`isStoryMode`, `running`, `nextActor`, quest progress) plus
 * control actions (pause/step/escalate/inject narration) that delegate to the
 * story-engine backend via `story-controls`.
 *
 * Registered as `window.storyState`; used from `story-view.html`,
 * `gm-story-panel.html` and `message-list.html`.
 */
import { apiFetch, } from "./htmx";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import { storyControl, } from "./story-controls";
import {
  activeChatId,
  activeQuests as activeQuestsOf,
  completedQuests as completedQuestsOf,
  offeredQuests as offeredQuestsOf,
  parseQuestBanners,
  qualityClass as qualityClassTier,
  questMilestones as questMilestonesOf,
  questProgressPct as questProgressPercent,
  questRewardChips as questRewardChipsOf,
  toast,
} from "./story-state/derived";
import { buildStoryConfigPayload, loaders, } from "./story-state/loaders";
import { mutations, } from "./story-state/mutations";
import { storyStream, } from "./story-state/stream";
import type {
  QuestBanner,
  QuestMilestone,
  StoryQuest,
  StoryStateComponent,
  StoryTurnMeta,
} from "./story-state/types";
import { DEFAULT_QUALITY_THRESHOLDS, STORY_TURN_STRATEGIES, } from "./story-state/types";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 270
/**
 * Story State — Alpine component for the story-mode chat view.
 *
 * Loads the story-mode read model for the active chat: story turns (next
 * actor, quality scores, GM prompt), world quests (progress), world state
 * (location time/weather, NPCs present) and participants (turn order). Exposes
 * derived state (`isStoryMode`, `running`, `nextActor`, quest progress) plus
 * control actions (pause/step/escalate/inject narration) that delegate to the
 * story-engine backend via `story-controls`.
 *
 * `gm-story-panel.html` and `message-list.html`.
 */
export { buildStoryConfigPayload, seedStoryConfig, } from "./story-state/loaders";
export type {
  QuestBanner,
  QuestMilestone,
  StoryConfigDraft,
  StoryParticipant,
  StoryQualityThresholds,
  StoryQuest,
  StoryStateComponent,
  StoryTurnMeta,
  StoryWorldState,
} from "./story-state/types";

const log = rootLog.child({ module: "story-state", },);

(globalThis as unknown as Record<string, unknown>).storyState = function(): StoryStateComponent {
  const component: StoryStateComponent = {
    chatId: null,
    isStoryMode: false,
    running: false,
    worldName: null,
    turnNumber: null,
    promptSent: null,
    nextActorName: null,
    actors: [],
    quests: [],
    worldState: { timeOfDay: null, weather: null, atmosphere: null, description: null, npcs: [], },
    banners: [],
    turnMeta: {},
    loading: false,
    error: null,
    _worldId: null,
    _locationId: null,
    worldStates: [],
    worldStatesTotal: 0,
    npcState: null,
    npcStateActorId: null,
    npcDraft: { health: "", mentalState: "", locationId: "", },
    locationEditing: false,
    locationSaving: false,
    locationDraft: { timeOfDay: "", weather: "", atmosphere: "", description: "", },
    storyConfig: {
      turnStrategy: "round_robin",
      maxTurns: null,
      qualityThresholds: { ...DEFAULT_QUALITY_THRESHOLDS, },
    },
    storyConfigStatusKey: null,
    storyConfigSaving: false,
    storyTurnStrategies: STORY_TURN_STRATEGIES,
    turnDetail: null,
    turnDetailLoading: false,
    turnResolving: false,
    _storyStream: null,
    _storyStreamWorldId: null,
    ...loaders,
    ...mutations,
    ...storyStream,

    /**
     * @returns {Promise<void>}
     */
    init(): Promise<void> {
      // In-page chat switches dispatch `chat-context-refresh` (chat-messages);
      // re-read so the panel never shows the previous chat's story state.
      // The listener is idempotent across Alpine re-inits of the same scope.
      const doc = globalThis.document;
      const onRefresh = (): void => {
        void this.refresh();
      };

      if (typeof doc?.addEventListener === "function" && !this._storyRefreshBound) {
        this._storyRefreshBound = true;
        this._onRefresh = onRefresh;
        doc.addEventListener("chat-context-refresh", onRefresh,);
      }

      return this.refresh();
    },

    /**
     * Alpine teardown hook: drop the chat-context-refresh listener so an
     * htmx-swapped scope does not keep refreshing a dead component.
     * @returns {void}
     */
    destroy(): void {
      const handler = this._onRefresh;
      if (handler) {
        this._onRefresh = undefined;
        this._storyRefreshBound = false;
        globalThis.document?.removeEventListener("chat-context-refresh", handler,);
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async refresh(): Promise<void> {
      const chatId = this._activeChatId();
      if (!chatId) { return; }
      // Chat switch: drop the previous world's stream before re-reading.
      if (this.chatId !== null && this.chatId !== chatId) { this.disconnectStoryStream(); }
      this.chatId = chatId;
      // Sequence token: a re-entered refresh (chat switch mid-flight)
      // replaces the token, and every loader drops its write when it sees a
      // token other than the one it captured — no cross-chat state bleed.
      const token = { chatId, };
      this._refreshToken = token;
      this.loading = true;
      this.error = null;
      try {
        await this._loadChat();
        if (this._refreshToken !== token) { return; }
        if (!this.isStoryMode) { return; }
        await Promise.allSettled([
          this._loadTurns(),
          this._loadQuests(),
          this._loadWorldState(),
          this._loadParticipants(),
          this.loadWorldStates(),
        ],);

        if (this._refreshToken !== token) { return; }

        // Live path: the `story-state` event re-triggers this refresh.
        this.connectStoryStream();
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error,);
        log.warn("Story state load failed", { chatId, error, },);
      } finally {
        if (this._refreshToken === token) { this.loading = false; }
      }
    },

    /**
     * @param {string} messageId
     * @returns {StoryTurnMeta | null}
     */
    turnForMessage(messageId: string,): StoryTurnMeta | null {
      return this.turnMeta[messageId] ?? null;
    },

    /**
     * @param {StoryQuest} quest
     * @returns {number}
     */
    questProgressPct(quest: StoryQuest,): number {
      return questProgressPercent(quest,);
    },

    activeQuests(): StoryQuest[] {
      return activeQuestsOf(this.quests,);
    },

    offeredQuests(): StoryQuest[] {
      return offeredQuestsOf(this.quests,);
    },

    completedQuests(): StoryQuest[] {
      return completedQuestsOf(this.quests,);
    },
    questMilestones(quest: StoryQuest,): QuestMilestone[] {
      return questMilestonesOf(quest,);
    },

    questRewardChips(quest: StoryQuest,): string[] {
      return questRewardChipsOf(quest,);
    },
    /**
     * CSS tier for a quality score: good (≥70) / mid (≥40) / low.
     * @param score
     */
    qualityClass(score: number,): string {
      return qualityClassTier(score,);
    },

    /**
     * @returns {Promise<void>}
     */
    /**
     * POST the FULL draft always: the backend configure route nulls any
     * omitted turnStrategy/maxTurns, so a partial submit would silently
     * clear the stored strategy/max-turns. Full-draft is mandatory.
     * @returns {Promise<void>}
     */
    async saveStoryConfig(): Promise<void> {
      const id = this.chatId;
      if (!id || this.storyConfigSaving) { return; }
      this.storyConfigSaving = true;
      this.storyConfigStatusKey = null;
      try {
        await apiFetch(`/api/v1/chats/${id}/story/configure`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(buildStoryConfigPayload(this.storyConfig,),),
        },);

        this.storyConfigStatusKey = "story.configSaved";
      } catch (error) {
        log.warn("Story config save failed", { chatId: id, error, },);
        this.storyConfigStatusKey = "story.configSaveFailed";
      } finally {
        this.storyConfigSaving = false;
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async togglePause(): Promise<void> {
      const id = this.chatId;
      if (!id) { return; }
      const result = await storyControl(id, this.running ? "pause" : "resume",);
      if (!result.ok) {
        this.notify(result.message ?? "story control failed", "error",);
        return;
      }

      this.running = !this.running;
    },

    /**
     * @returns {Promise<void>}
     */
    async stepTurn(): Promise<void> {
      if (!this.chatId) { return; }
      const result = await storyControl(this.chatId, "step",);
      if (!result.ok) { this.notify(result.message ?? "step unavailable", "error",); }
    },

    /**
     * @returns {Promise<void>}
     */
    async escalateToMe(): Promise<void> {
      if (!this.chatId) { return; }
      const result = await storyControl(this.chatId, "escalate",);
      if (!result.ok) { this.notify(result.message ?? "escalation unavailable", "error",); }
    },

    /**
     * @returns {Promise<void>}
     */
    async injectNarration(): Promise<void> {
      if (!this.chatId) { return; }
      const result = await storyControl(this.chatId, "narration",);
      if (!result.ok) { this.notify(result.message ?? "narration unavailable", "error",); }
    },

    /**
     * @param {string} name
     * @returns {Promise<void>}
     */
    async createQuest(name: string,): Promise<void> {
      const worldId = this._worldId;
      if (!worldId || !name.trim()) { return; }
      try {
        const res = await apiFetch(`/api/v1/worlds/${worldId}/quests`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ name: name.trim(), type: "composite", },),
        },);

        if (res.ok) {
          await this._loadQuests();
          this.notify("Quest created",);
        } else {
          this.notify("Quest creation failed", "error",);
        }
      } catch (error) {
        log.warn("Quest creation failed", { worldId, error, },);
        this.notify("Quest creation failed", "error",);
      }
    },

    /**
     * Accept an offered quest for the player, then reload the quest log.
     * @param {string} questId
     * @returns {Promise<void>}
     */
    async acceptQuest(questId: string, assigneeActorId?: string,): Promise<void> {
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
     * @param {string} questId
     * @returns {Promise<void>}
     */
    async deleteQuest(questId: string,): Promise<void> {
      try {
        const res = await apiFetch(`/api/v1/quests/${questId}`, { method: "DELETE", },);
        if (res.ok) {
          const { quests, } = this;
          for (let i = quests.length - 1; i >= 0; i--) {
            const quest = quests[i];
            if (quest?.id === questId) { quests.splice(i, 1,); }
          }

          this.notify("Quest deleted",);
        } else {
          this.notify("Quest deletion failed", "error",);
        }
      } catch (error) {
        log.warn("Quest deletion failed", { questId, error, },);
        this.notify("Quest deletion failed", "error",);
      }
    },

    /**
     * @param {string} message
     * @param {unknown} type
     * @returns {void}
     */
    notify(message: string, type = "info",): void {
      toast(message, type,);
    },

    /**
     * @returns {string | null}
     */
    _activeChatId(): string | null {
      return activeChatId();
    },

    /**
     * @param {string} raw
     * @returns {QuestBanner[]}
     */
    _parseQuestBanners(raw: string,): QuestBanner[] {
      return parseQuestBanners(raw,);
    },
  };

  return component;
};
