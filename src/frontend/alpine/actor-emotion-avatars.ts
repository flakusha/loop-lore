// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 490

// ── Character-scoped emotion avatar batch generation panel.
// Drives:
//   GET    /api/v1/actors/:actorId/emotion-avatars/jobs
//   POST   /api/v1/actors/:actorId/emotion-avatars
//   GET    /api/v1/actors/:actorId/emotion-avatars/jobs/:jobId
//   GET    /api/v1/actors/:actorId/emotion-avatars/jobs/:jobId/stream (SSE)
//   POST   /api/v1/actors/:actorId/emotion-avatars/jobs/:jobId/cancel
// Pairs with `src/components/character/emotion-avatars-panel.html`.
import { EmotionType, } from "../../db/enums-character/avatar";
import { safeResponseJson, } from "../../utils";
import { avatarCircleObjectPosition, } from "../avatar-focal";
import type {
  ActorEmotionAvatarsState,
  EmotionAvatarJob,
  JobProgress,
  JobStatus,
} from "./actor-emotion-avatars-types";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";
import { log as rootLog, } from "./logger";

export type {
  ActorEmotionAvatarsState,
  EmotionAvatarJob,
  JobStatus,
} from "./actor-emotion-avatars-types";

const log = rootLog.child({ module: "actor-emotion-avatars", },);

const emptySelection = (): string[] => [];

/** Every emotion type the backend can generate, in canonical order. */
const ALL_EMOTIONS: string[] = Object.values(EmotionType,);

/** The avatar rows of the actor-avatar endpoint (only the fields used here). */
interface ActorAvatar {
  id: string;
  assetId: string;
  label: string;
  /** Outfit variant dimension; null/undefined = a base (outfitless) variant. */
  outfitId?: string | null;
  tags?: Record<string, string | undefined>;
}

/** The seed fields shared by the batch and the regenerate request. */
function seedFields(
  seed: number | null,
  reuseSeed: boolean,
): { seed?: number; seedStrategy?: "reuse" } {
  if (reuseSeed) { return { seedStrategy: "reuse", }; }
  if (seed === null || seed === undefined || !Number.isFinite(seed,)) { return {}; }
  return { seed, };
}

export const actorEmotionAvatars: ActorEmotionAvatarsState = {
  _eaActorId: null,
  jobs: [],
  jobsLoading: false,
  jobsError: "",
  baseAvatarId: "",
  selectedEmotions: emptySelection(),
  promptPrefix: "",
  negativePrompt: "",
  seed: null,
  reuseSeed: false,
  variants: [],
  /** Every emotion type the backend can generate. */
  emotionTypes: ALL_EMOTIONS,
  busy: false,
  message: "",
  error: "",
  pollIntervalMs: 2_000,
  _pollHandle: null,
  _pollInterval: null,
  _destroyed: false,
  _initGeneration: 0,
  _eaStreams: new Map(),
  _avatarCircleStyles: {} as Record<string, string>,

  /**
   * CSS object-position for a variant thumbnail. Reads only an explicit
   * avatar_circle row; starts the memoized fetch on first sight and returns
   * "" until it resolves so today's rendering is unchanged.
   * @param assetId - Variant asset id.
   * @returns "X% Y%", or "" when nothing explicit is set.
   */
  avatarCircleStyle(assetId: string,): string {
    return avatarCircleObjectPosition(assetId, this._avatarCircleStyles, (update,) => {
      this._avatarCircleStyles = update(this._avatarCircleStyles,);
    },);
  },

  setActorId(actorId: string,) {
    if (this._eaActorId === actorId) { return; }
    this._eaActorId = actorId;
    for (const source of this._eaStreams.values()) { source.close(); }
    this._eaStreams.clear();
    this.jobs = [];
    this.jobsError = "";
    this.baseAvatarId = "";
    this.selectedEmotions = emptySelection();
    this.promptPrefix = "";
    this.negativePrompt = "";
    this.seed = null;
    this.reuseSeed = false;
    this.variants = [];
    this.busy = false;
    this.message = "";
    this.error = "";
    this.stopPolling();
  },

  isJobActive(job: EmotionAvatarJob,) {
    return job.status === "queued" || job.status === "running";
  },
  isJobRegenerable(job: EmotionAvatarJob,) {
    return job.status === "failed" || job.status === "cancelled";
  },

  async listJobs() {
    const actorId = this._eaActorId;
    if (!actorId || this._destroyed) { return; }
    this.jobsLoading = true;
    this.jobsError = "";
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/emotion-avatars/jobs`, {},);
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      if (!res.ok) {
        this.jobsError = t("status.emotionAvatarsLoadFailed",);
        return;
      }

      const parsed3 = await safeResponseJson(res,) as any;
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      if (parsed3 === null) { throw new Error("Malformed JSON response",); }
      const body = parsed3 as { data?: EmotionAvatarJob[] } | EmotionAvatarJob[];
      const oldProgress = new Map<string, JobProgress>();
      for (const j of this.jobs) {
        if (j.progress) { oldProgress.set(j.id, j.progress,); }
      }

      this.jobs = Array.isArray(body,) ? body : (body.data ?? []);
      for (const j of this.jobs) {
        const p = oldProgress.get(j.id,);
        if (p) { j.progress = p; }
      }

      // Live progress over SSE; polling below remains the fallback.
      this._connectActiveJobStreams();
    } catch (error) {
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      log.error("Failed to list emotion avatar jobs", error instanceof Error ? error : undefined, {},);
      this.jobsError = t("status.emotionAvatarsLoadFailed",);
    } finally {
      if (this._eaActorId === actorId) { this.jobsLoading = false; }
    }
  },

  toggleEmotion(emotion: string,) {
    const i = this.selectedEmotions.indexOf(emotion,);
    if (i >= 0) { this.selectedEmotions.splice(i, 1,); }
    else { this.selectedEmotions.push(emotion,); }
  },

  async startGeneration() {
    const actorId = this._eaActorId;
    if (!actorId || this.busy) { return false; }
    this._destroyed = false;
    if (!this.baseAvatarId.trim()) {
      this.error = t("status.emotionAvatarsBaseRequired",);
      return false;
    }

    this.busy = true;
    this.error = "";
    this.message = "";
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/emotion-avatars`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          baseAvatarId: this.baseAvatarId.trim(),
          emotions: this.selectedEmotions,
          promptPrefix: this.promptPrefix || undefined,
          negativePrompt: this.negativePrompt || undefined,
          ...seedFields(this.seed, this.reuseSeed,),
        },),
      },);

      if (!res.ok) {
        const body = ((await safeResponseJson(res,)) ?? ({} as Record<string, unknown>)) as {
          message?: string;
        };

        this.error = body.message ?? t("status.emotionAvatarsStartFailed",);
        return false;
      }

      this.message = t("status.emotionAvatarsStarted",);
      await this.refresh();
      this.startPolling();
      return true;
    } catch (error) {
      log.error("Failed to start emotion avatar generation", error instanceof Error ? error : undefined, {},);
      this.error = t("status.emotionAvatarsStartFailed",);
      return false;
    } finally {
      this.busy = false;
    }
  },

  async loadVariants() {
    const actorId = this._eaActorId;
    if (!actorId || this._destroyed) { return; }
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/avatars`, {},);
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      if (!res.ok) { return; }
      const body = (await safeResponseJson(res,)) as (ActorAvatar[]) | null;
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      if (body === null) { throw new Error("Malformed JSON response",); }
      // Only the base (outfitless) emotion slots are re-rollable here; the
      // outfit-scoped slots belong to the wardrobe panel.
      this.variants = (Array.isArray(body,) ? body : [])
        .filter((avatar,) => !avatar.outfitId && avatar.tags?.emotion)
        .map((avatar,) => ({
          id: avatar.id,
          assetId: avatar.assetId,
          label: avatar.label,
          emotion: avatar.tags?.emotion ?? "",
        }));
    } catch (error) {
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      log.error(
        "Failed to load emotion avatar variants",
        error instanceof Error ? error : undefined,
        {},
      );
    }
  },

  async refresh() {
    await this.listJobs();
    await this.loadVariants();
  },

  async regenerate(emotions?: string[],) {
    const actorId = this._eaActorId;
    if (!actorId || this.busy) { return false; }
    // A user action proves the scope is alive: Alpine/htmx morphs can fire
    // the init cleanup on a preserved scope without re-running init.
    this._destroyed = false;
    this.busy = true;
    this.error = "";
    this.message = "";
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/emotion-avatars/regenerate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          ...(emotions && emotions.length > 0 ? { emotions, } : {}),
          replace: "slot",
          ...seedFields(this.seed, this.reuseSeed,),
        },),
      },);

      if (!res.ok) {
        const body = ((await safeResponseJson(res,)) ?? ({} as Record<string, unknown>)) as {
          message?: string;
        };

        this.error = body.message ?? t("status.emotionAvatarsStartFailed",);
        return false;
      }

      this.message = t("status.emotionAvatarsStarted",);
      await this.refresh();
      this.startPolling();
      return true;
    } catch (error) {
      log.error(
        "Failed to regenerate emotion avatars",
        error instanceof Error ? error : undefined,
        {},
      );

      this.error = t("status.emotionAvatarsStartFailed",);
      return false;
    } finally {
      this.busy = false;
    }
  },

  async cancelJob(jobId: string,) {
    const actorId = this._eaActorId;
    if (!actorId || this.busy || !jobId) { return; }
    this._destroyed = false;
    this.busy = true;
    this.error = "";
    try {
      const res = await apiFetch(
        `/api/v1/actors/${actorId}/emotion-avatars/jobs/${jobId}/cancel`,
        { method: "POST", },
      );

      if (!res.ok) {
        const body = ((await safeResponseJson(res,)) ?? ({} as Record<string, unknown>)) as {
          message?: string;
        };

        this.error = body.message ?? t("status.emotionAvatarsCancelFailed",);
        return;
      }

      await this.refreshJob(jobId,);
      this.stopPolling();
      await this.refresh();
      this.startPolling();
    } catch (error) {
      log.error("Failed to cancel emotion avatar job", error instanceof Error ? error : undefined, {},);
      this.error = t("status.emotionAvatarsCancelFailed",);
    } finally {
      this.busy = false;
    }
  },

  async refreshJob(jobId: string,) {
    const actorId = this._eaActorId;
    if (!actorId || !jobId || this._destroyed) { return; }
    try {
      const res = await apiFetch(
        `/api/v1/actors/${actorId}/emotion-avatars/jobs/${jobId}`,
        {},
      );

      if (this._destroyed || this._eaActorId !== actorId) { return; }

      if (!res.ok) { return; }
      const parsed2 = await safeResponseJson(res,) as any;
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      if (parsed2 === null) { throw new Error("Malformed JSON response",); }
      const job = parsed2 as EmotionAvatarJob;
      const idx = this.jobs.findIndex((j,) => j.id === job.id);
      if (idx >= 0) {
        // The server job carries no live progress; keep the SSE-fed snapshot.
        const existing = this.jobs[idx];
        if (existing?.progress) { job.progress = existing.progress; }
        this.jobs.splice(idx, 1, job,);
      } else {
        this.jobs.push(job,);
      }
    } catch (error) {
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      log.error("Failed to refresh emotion avatar job", error instanceof Error ? error : undefined, {},);
    }
  },

  startPolling() {
    if (this._destroyed) { return; }
    this.stopPolling();
    const tick = async () => {
      if (this._destroyed) {
        this.stopPolling();
        return;
      }

      const active = this.jobs.filter(this.isJobActive,);
      if (active.length === 0) {
        this.stopPolling();
        return;
      }

      for (const job of active) { await this.refreshJob(job.id,); }
      const stillActive = this.jobs.some(this.isJobActive,);
      if (!stillActive) {
        this.stopPolling();
        // The finished job re-pointed the emotion bindings: reload the grid.
        await this.loadVariants();
      }
    };

    this._pollInterval = setInterval(() => {
      void tick();
    }, this.pollIntervalMs,);

    this._pollHandle = setTimeout(() => {
      // First tick fires sooner so the UI updates without waiting for the
      // full interval; the interval handle keeps polling alive.
      void tick();
    }, 100,);
  },

  /**
   * Alpine lifecycle: load the panel state, then release the poll and every
   * job stream when htmx swaps the partial out (cleanup returned from init).
   * @returns cleanup that stops polling and closes all open job streams.
   */
  init(this: ActorEmotionAvatarsState,): () => void {
    // Alpine may fire this cleanup when htmx morphs the panel subtree,
    // then re-run init on the morphed node. The generation token keeps a
    // stale cleanup from disabling the revived scope.
    const generation = this._initGeneration + 1;
    this._initGeneration = generation;
    this._destroyed = false;
    void this.refresh();
    this.startPolling();
    return () => {
      this.stopPolling();
      for (const jobId of [...this._eaStreams.keys(),]) {
        this._closeJobStream(jobId,);
      }

      if (this._initGeneration === generation) { this._destroyed = true; }
    };
  },

  stopPolling() {
    if (this._pollHandle) {
      clearTimeout(this._pollHandle,);
      this._pollHandle = null;
    }

    if (this._pollInterval) {
      clearInterval(this._pollInterval,);
      this._pollInterval = null;
    }
  },

  /**
   * Open (or replace) the SSE progress stream for a job.
   * @param jobId
   * @returns void
   */
  connectJobStream(jobId: string,) {
    const actorId = this._eaActorId;
    if (!actorId || !jobId || this._destroyed) { return; }
    this._closeJobStream(jobId,);
    const source = new EventSource(
      `/api/v1/actors/${actorId}/emotion-avatars/jobs/${jobId}/stream`,
    );

    this._eaStreams.set(jobId, source,);
    source.addEventListener("progress", (event,) => {
      // Stale guard: ignore events that arrive after the actor switched.
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      const parsed = jsonParseOr<{ done?: unknown; total?: unknown; status?: unknown } | null>(
        String((event as MessageEvent).data,),
        null,
      );

      if (!parsed) { return; }
      const job = this.jobs.find((j,) => j.id === jobId);
      if (!job) { return; }
      const status = typeof parsed.status === "string" ? parsed.status : job.status;
      const progress: JobProgress = {
        jobId,
        done: typeof parsed.done === "number" ? parsed.done : 0,
        total: typeof parsed.total === "number" ? parsed.total : 0,
        status: status as JobStatus,
      };

      job.progress = progress;
      // Terminal status: close the stream and pull the final job state.
      // (EventSource would otherwise reconnect to a finished job forever.)
      if (status !== "queued" && status !== "running") {
        this._closeJobStream(jobId,);
        void this.refreshJob(jobId,);
      }
    },);

    source.addEventListener("done", () => {
      if (this._destroyed || this._eaActorId !== actorId) { return; }
      this._closeJobStream(jobId,);
      void this.refreshJob(jobId,);
    },);

    source.onerror = () => {
      // A dead stream (server restart, vanished job) must not reconnect
      // forever; polling remains the fallback.
      this._closeJobStream(jobId,);
    };
  },

  /**
   * Close the SSE progress stream for a job, if open.
   * @param jobId
   * @returns void
   */
  _closeJobStream(jobId: string,) {
    const source = this._eaStreams.get(jobId,);
    if (source) {
      source.close();
      this._eaStreams.delete(jobId,);
    }
  },

  /**
   * Open SSE progress streams for every active job in the list (private).
   * @returns void
   */
  _connectActiveJobStreams() {
    for (const job of this.jobs) {
      if (this.isJobActive(job,)) { this.connectJobStream(job.id,); }
    }
  },
};

/**
 * Build the Alpine scope for the emotion avatars panel.
 * @param actorId
 * @returns the emotion avatars panel state.
 */
export function actorEmotionAvatarsFactory(actorId: string,): ActorEmotionAvatarsState {
  const state = Object.create(actorEmotionAvatars,) as ActorEmotionAvatarsState;
  state._eaActorId = null;
  state.jobs = [];
  state.jobsLoading = false;
  state.jobsError = "";
  state.baseAvatarId = "";
  state.selectedEmotions = emptySelection();
  state.promptPrefix = "";
  state.negativePrompt = "";
  state.seed = null;
  state.reuseSeed = false;
  state.variants = [];
  state.emotionTypes = ALL_EMOTIONS;
  state.busy = false;
  state.message = "";
  state.error = "";
  state._pollHandle = null;
  state._pollInterval = null;
  state._eaStreams = new Map();
  state.setActorId(actorId,);
  return state;
}

(globalThis as Record<string, unknown>).actorEmotionAvatarsFactory = actorEmotionAvatarsFactory;
(globalThis as Record<string, unknown>).actorEmotionAvatars = actorEmotionAvatars;

if (typeof window !== "undefined") {
  window.addEventListener("emotion-avatars:refresh", (e: Event,) => {
    const actorId = (e as CustomEvent<{ actorId?: string }>).detail?.actorId;
    if (actorId && actorId === actorEmotionAvatars._eaActorId) { void actorEmotionAvatars.refresh(); }
  },);
}
