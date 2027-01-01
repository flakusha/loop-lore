// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Global generation pause control (admin slice + shared wire helpers).
 *
 * The server keeps the state in system_config.generation_paused; the admin
 * routes are GET/PUT /api/v1/admin/generation/pause (admin.system). Pausing
 * stops NEW generation starts; running work continues and is cancelled from
 * its own controls.
 */
import { type Static, Type, } from "@sinclair/typebox";
import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { parse, } from "./validation";

/** The system_config key the server reads. */
export const GENERATION_PAUSE_KEY = "generation_paused";
/** Admin pause control route (also read by the harness queue panel). */
export const GENERATION_PAUSE_URL = "/api/v1/admin/generation/pause";

/** GET/PUT body: `{ paused, key, updatedAt }`. */
export const GenerationPauseResponse = Type.Object({
  paused: Type.Boolean(),
  key: Type.String(),
  updatedAt: Type.Union([Type.String(), Type.Null(),],),
},);
export type GenerationPauseSnapshot = Static<typeof GenerationPauseResponse>;

/** Read the current pause state. Throws on transport or shape failure. */
export async function readGenerationPause(): Promise<GenerationPauseSnapshot> {
  const res = await apiFetch(GENERATION_PAUSE_URL, { headers: { Accept: "application/json", }, },);
  return parse(GenerationPauseResponse, await safeResponseJson(res,),);
}

/** Set the pause state. Throws on transport or shape failure. */
export async function writeGenerationPause(
  paused: boolean,
  reason?: string,
): Promise<GenerationPauseSnapshot> {
  const res = await apiFetch(GENERATION_PAUSE_URL, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Accept: "application/json", },
    body: jsonBody(reason ? { paused, reason, } : { paused, },),
  },);

  return parse(GenerationPauseResponse, await safeResponseJson(res,),);
}

/** Message for a failed pause request (401/403 are ordinary admin states). */
export function generationPauseErrorMessage(error: unknown, fallbackKey: string,): string {
  const status = (error as { status?: number } | null)?.status;
  if (status === 403) { return t("admin.generationPause.forbidden",); }
  if (status === 401 || (error instanceof Error && error.message === "Unauthorized")) {
    return t("admin.generationPause.unauthorized",);
  }

  return getThrownErrorMessage(error, t(fallbackKey,),); // i18n-dynamic-key
}

/** System-tab slice: status, loading/error state, and the pause/resume toggle. */
export const adminGenerationPause = {
  generationPaused: false,
  generationPauseUpdatedAt: null as string | null,
  generationPauseLoading: false,
  generationPauseSaving: false,
  generationPauseError: "",

  async loadGenerationPause(): Promise<void> {
    if (this.generationPauseLoading) { return; }
    this.generationPauseLoading = true;
    this.generationPauseError = "";
    try {
      const state = await readGenerationPause();
      this.generationPaused = state.paused;
      this.generationPauseUpdatedAt = state.updatedAt;
    } catch (error) {
      this.generationPauseError = generationPauseErrorMessage(error, "admin.generationPause.loadFailed",);
    } finally {
      this.generationPauseLoading = false;
    }
  },

  async toggleGenerationPause(): Promise<void> {
    if (this.generationPauseSaving) { return; }
    this.generationPauseSaving = true;
    this.generationPauseError = "";
    try {
      const state = await writeGenerationPause(!this.generationPaused,);
      this.generationPaused = state.paused;
      this.generationPauseUpdatedAt = state.updatedAt;
    } catch (error) {
      this.generationPauseError = generationPauseErrorMessage(error, "admin.generationPause.saveFailed",);
    } finally {
      this.generationPauseSaving = false;
    }
  },
};
