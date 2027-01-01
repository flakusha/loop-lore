// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 320

// Quests Page component (quests.html)
import { safeResponseJson, } from "../../utils";
import { autoResize as autoResizeImpl, } from "../alpine/auto-resize";
import { formatDisplayDate, } from "../alpine/chat-utils/time";
import { jsonBody, jsonParseOr, } from "../alpine/json";
import { log as rootLog, } from "../alpine/logger";
import { feFetch, getThrownErrorMessage, } from "../fe-fetch";
import { showToast, t, } from "../ui";
import {
  buildQuestRewards,
  formatObjectivesInput,
  formatQuestRewards,
  formatRewardItemsInput,
  parseObjectivesInput,
  parseQuestObjectives,
  parseQuestRewards,
  type QuestRow,
  type WorldOption,
} from "./quests-parts";
import { getErrorMessage, } from "./shared";

import {
  questMilestones as questMilestonesOf,
  questRewardChips as questRewardChipsOf,
} from "../alpine/story-state/derived";
import type { QuestMilestone, } from "../alpine/story-state/types";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 320
// Quests Page component (quests.html)

const log = rootLog.child({ module: "quests", },);

/**
 * Numeric form fallback that keeps a legitimate 0: `Number(x) || fallback`
 * silently rewrote 0 (a valid quest priority) to the default.
 * @param value parsed form value
 * @param fallback used for blank/non-numeric input
 * @returns {number} the parsed value when finite, else the fallback
 */
export function finiteOr(value: string | number, fallback: number,): number {
  if (typeof value === "string" && value.trim() === "") { return fallback; }
  const n = Number(value,);
  return Number.isFinite(n,) ? n : fallback;
}

/**
 * Parse an optional JSON form field. Blank is valid-but-absent; malformed
 * JSON or the wrong container shape is reported so the caller can toast
 * instead of submitting something the route schema will reject.
 * @param raw textarea value
 * @param kind expected container: plain object (default) or array
 * @returns parsed value, or `invalid` when it could not be accepted
 */
export function parseJsonInput(
  raw: string,
  kind: "object" | "array" = "object",
): { value?: unknown; invalid: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) { return { invalid: false, }; }
  const value = jsonParseOr<unknown>(trimmed, undefined,);
  if (value === undefined) { return { invalid: true, }; }
  const isObject = typeof value === "object" && value !== null && !Array.isArray(value,);
  const ok = kind === "array" ? Array.isArray(value,) : isObject;
  return ok ? { value, invalid: false, } : { invalid: true, };
}

globalThis.questsPage = function() {
  return {
    worldId: "",
    worldName: "",
    selectedWorldId: "",
    worldOptions: [] as WorldOption[],
    quests: [] as QuestRow[],
    loading: false,
    page: 1,
    pageSize: 20,
    total: 0,
    /** Monotonic load guard: rapid paging must not paint a stale page. */
    loadSeq: 0,

    showCreateForm: false,
    createName: "",
    createDescription: "",
    createType: "collection",
    createCategory: "side",
    createPriority: 5,
    createTarget: 10,
    createGiverActorId: "",
    createAssigneeActorId: "",
    createDeadline: "",
    createRewardXp: 0,
    createRewardItems: "",
    createObjectives: "",
    createRewards: "",
    createNarrativeHooks: "",
    createConfig: "",

    confirmDeleteQuest: "",

    get totalPages(): number {
      return Math.ceil(this.total / this.pageSize,) || 1;
    },

    async init() {
      const params = new URLSearchParams(globalThis.location.search,);
      this.worldId = params.get("worldId",) || "";

      if (this.worldId) {
        // Verify the world exists before rendering — a stale/deleted id
        // in the URL must not force a blank quests page.
        try {
          const wRes = await feFetch(`/api/v1/worlds/${encodeURIComponent(this.worldId,)}`, {
            headers: { Accept: "application/json", },
          },);

          if (!wRes.ok) {
            globalThis.location.assign("/views/quests",);
            return;
          }
        } catch {
          globalThis.location.assign("/views/quests",);
          return;
        }

        await this.loadQuests();
      } else {
        await this.loadWorlds();
      }
    },

    async loadWorlds() {
      try {
        const res = await feFetch("/api/v1/worlds?pageSize=100", { headers: { Accept: "application/json", }, },);
        if (res.ok) {
          const data = await safeResponseJson(res,) as any;
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.worldOptions = data.data || [];
        }
      } catch {
        log.warn("Failed to load worlds",);
      }
    },

    goToWorld(id: string,) {
      if (!id) { return; }
      globalThis.location.search = `?worldId=${encodeURIComponent(id,)}`;
    },

    async loadQuests() {
      const seq = ++this.loadSeq;
      this.loading = true;
      try {
        const res = await feFetch(
          `/api/v1/worlds/${encodeURIComponent(this.worldId,)}/quests?page=${this.page}&pageSize=${this.pageSize}`,
          { headers: { Accept: "application/json", }, },
        );

        if (res.ok) {
          const data = await safeResponseJson(res,) as any;
          if (data === null) { throw new Error("Malformed JSON response",); }
          if (seq !== this.loadSeq) { return; }
          this.quests = data.data || [];
          this.total = data.total || 0;
        }

        if (!this.worldName) {
          const wRes = await feFetch(`/api/v1/worlds/${encodeURIComponent(this.worldId,)}`, {
            headers: { Accept: "application/json", },
          },);

          if (seq !== this.loadSeq) { return; }
          if (wRes.ok) {
            const wData = await safeResponseJson(wRes,) as any;
            if (wData === null) { throw new Error("Malformed JSON response",); }
            this.worldName = wData.name || "";
          }
        }
      } catch {
        if (seq === this.loadSeq) { showToast("error", t("toasts.failedLoadQuests",),); }
      } finally {
        if (seq === this.loadSeq) { this.loading = false; }
      }
    },

    async goPage(p: number,) {
      this.page = p;
      await this.loadQuests();
    },

    async createQuest() {
      if (!this.createName.trim()) { return; }

      const rewardsParsed = parseJsonInput(this.createRewards ?? "", "object",);
      const hooksParsed = parseJsonInput(this.createNarrativeHooks ?? "", "array",);
      const configParsed = parseJsonInput(this.createConfig ?? "", "object",);
      if (rewardsParsed.invalid || hooksParsed.invalid || configParsed.invalid) {
        showToast("error", "Enter valid JSON.",);
        return;
      }

      try {
        const body: Record<string, unknown> = {
          name: this.createName.trim(),
          description: this.createDescription.trim() || "",
          type: this.createType,
          category: this.createCategory,
          priority: finiteOr(this.createPriority, 5,),
          target: finiteOr(this.createTarget, 10,),
          giverActorId: this.createGiverActorId.trim() || null,
          assigneeActorId: this.createAssigneeActorId.trim() || null,
          deadline: this.createDeadline.trim() || null,
          rewards: this.createRewards?.trim()
            ? (rewardsParsed.value ?? null)
            : buildQuestRewards(this.createRewardXp, this.createRewardItems,),
          narrativeHooks: this.createNarrativeHooks?.trim()
            ? hooksParsed.value
            : parseObjectivesInput(this.createObjectives,),
          ...(configParsed.value !== undefined ? { config: configParsed.value, } : {}),
        };

        const res = await feFetch(`/api/v1/worlds/${encodeURIComponent(this.worldId,)}/quests`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(body,),
        },);

        if (res.ok) {
          showToast("success", t("toasts.questCreated",),);
          this.showCreateForm = false;
          this.createName = "";
          this.createDescription = "";
          this.createPriority = 5;
          this.createTarget = 10;
          this.createGiverActorId = "";
          this.createAssigneeActorId = "";
          this.createDeadline = "";
          this.createRewardXp = 0;
          this.createRewardItems = "";
          this.createObjectives = "";
          this.createRewards = "";
          this.createNarrativeHooks = "";
          this.createConfig = "";
          await this.loadQuests();
        } else {
          showToast("error", await getErrorMessage(res, t("toasts.failedCreateQuest",),),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },

    async deleteQuest(questId: string,) {
      if (this.confirmDeleteQuest !== questId) { return; }
      try {
        const res = await feFetch(`/api/v1/quests/${encodeURIComponent(questId,)}`, { method: "DELETE", },);
        if (res.ok) {
          showToast("success", t("toasts.questDeleted",),);
          this.confirmDeleteQuest = "";
          await this.loadQuests();
        } else {
          showToast("error", await getErrorMessage(res, t("toasts.failedDeleteQuest",),),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },

    expandedQuest: "",
    editName: "",
    editDescription: "",
    editPriority: 5,

    editTarget: 10,
    editGiverActorId: "",
    editAssigneeActorId: "",
    editDeadline: "",
    editRewardXp: 0,
    editRewardItems: "",
    editRewards: "",
    editRewardsSeed: "",
    editObjectives: "",
    advanceDelta: 1,

    formatDate(iso: string | null,): string {
      if (!iso) { return "-"; }
      return formatDisplayDate(iso, "date",);
    },

    progressPct(q: QuestRow,): number {
      if (!q.target || q.target <= 0) { return 0; }
      return Math.min(100, Math.round(((q.progress ?? 0) / q.target) * 100,),);
    },

    expandQuest(questId: string,) {
      if (this.expandedQuest === questId) {
        this.expandedQuest = "";
        return;
      }

      this.expandedQuest = questId;
      const q = this.quests.find((x: QuestRow,) => x.id === questId);
      if (q) {
        this.editName = q.name;
        this.editDescription = q.description || "";
        this.editPriority = q.priority;

        this.editTarget = q.target;
        this.editGiverActorId = q.giver_actor_id ?? "";
        this.editAssigneeActorId = q.assignee_actor_id ?? "";
        this.editDeadline = (q.deadline ?? "").slice(0, 10,);
        this.editRewards = q.rewards ?? "";
        this.editRewardsSeed = q.rewards ?? "";
        this.editRewardXp = parseQuestRewards(q.rewards,).xp ?? 0;
        this.editRewardItems = formatRewardItemsInput(q.rewards,);
        this.editObjectives = formatObjectivesInput(q.narrative_hooks,);
      }
    },

    async saveQuest(questId: string,) {
      const existing = this.quests.find((x: QuestRow,) => x.id === questId);
      const editRewardsParsed = parseJsonInput(this.editRewards ?? "", "object",);
      if (editRewardsParsed.invalid) {
        showToast("error", "Enter valid JSON.",);
        return;
      }
      const parsedRewards = editRewardsParsed.value as Record<string, unknown> | undefined;
      try {
        const res = await feFetch(`/api/v1/quests/${encodeURIComponent(questId,)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.editName.trim(),
            description: this.editDescription.trim() || null,
            priority: finiteOr(this.editPriority, 5,),
            target: finiteOr(this.editTarget, 10,),
            giverActorId: this.editGiverActorId.trim() || null,
            assigneeActorId: this.editAssigneeActorId.trim() || null,
            deadline: this.editDeadline.trim() || null,
            rewards: this.editRewards !== this.editRewardsSeed && parsedRewards && Object.keys(parsedRewards,).length
              ? parsedRewards
              : buildQuestRewards(this.editRewardXp, this.editRewardItems, existing?.rewards,),
            narrativeHooks: parseObjectivesInput(this.editObjectives,),
          },),
        },);

        if (res.ok) {
          showToast("success", t("toasts.questUpdated",),);
          this.expandedQuest = "";
          await this.loadQuests();
        } else {
          showToast("error", await getErrorMessage(res, t("toasts.failed",),),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },

    questRewards(q: QuestRow,): string[] {
      return formatQuestRewards(q.rewards,);
    },

    questObjectives(q: QuestRow,): { progress: number; narrative: string }[] {
      return parseQuestObjectives(q.narrative_hooks,);
    },

    async acceptQuest(questId: string, assigneeActorId?: string,) {
      try {
        const res = await feFetch(`/api/v1/quests/${encodeURIComponent(questId,)}/accept`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(assigneeActorId ? { assigneeActorId, } : {},),
        },);

        if (res.ok) {
          showToast("success", t("toasts.questAccepted",),);
          await this.loadQuests();
        } else {
          showToast("error", await getErrorMessage(res, t("toasts.failedAcceptQuest",),),);
        }
      } catch (error) {
        showToast("error", getThrownErrorMessage(error, t("toasts.failedAcceptQuest",),),);
      }
    },

    questMilestones(q: QuestRow,): QuestMilestone[] {
      return questMilestonesOf(q,);
    },

    questRewardChips(q: QuestRow,): string[] {
      return questRewardChipsOf(q,);
    },

    async advanceQuest(questId: string,) {
      try {
        const res = await feFetch(`/api/v1/quests/${encodeURIComponent(questId,)}/progress`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ delta: Number(this.advanceDelta,) || 1, },),
        },);

        if (res.ok) {
          const entry = await safeResponseJson(res,) as any;
          if (entry === null) { throw new Error("Malformed JSON response",); }
          const q = this.quests.find((x: QuestRow,) => x.id === questId);
          if (q) { q.progress = entry.progress ?? (q.progress ?? 0) + (Number(this.advanceDelta,) || 1); }
          showToast("success", t("toasts.questProgressAdvanced",),);
        } else {
          showToast("error", await getErrorMessage(res, t("toasts.failed",),),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },
    autoResize(el: HTMLTextAreaElement,) {
      autoResizeImpl(el,);
    },
  };
};
