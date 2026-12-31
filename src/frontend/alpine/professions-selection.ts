// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Profession detail selection for the Alpine panel.
 *
 * Split from `professions.ts` for the 250-line size ceiling; spread into
 * the panel mixin like the progression mirror.
 */
import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "professions", },);

/** Select (or toggle off) a profession and load its specializations. */
export async function selectProfession(this: ChatState, id: string,): Promise<void> {
  if (this.selectedProfessionId === id) {
    this.selectedProfessionId = null;
    this.selectedProfessionSpecs = null;
    return;
  }

  this.selectedProfessionId = id;
  this.selectedProfessionSpecs = null;
  try {
    const res = await apiFetch(`/api/v1/rpg/professions/${encodeURIComponent(id,)}`,);
    const parsed = await safeResponseJson(res,) as { specializations?: ChatState["selectedProfessionSpecs"] } | null;
    if (parsed === null) { throw new Error("Malformed JSON response",); }
    this.selectedProfessionSpecs = Array.isArray(parsed.specializations,) ? parsed.specializations : [];
  } catch (error) {
    // feFetch throws for non-2xx; 404 is "not visible" — drop the selection quietly.
    if ((error as { status?: number } | null)?.status === 404) {
      this.selectedProfessionId = null;
      return;
    }

    log.error("Failed to load profession details", error instanceof Error ? error : undefined,);
    this.professionsError = getThrownErrorMessage(error, t("rpg.professions.loadFailed",),);
  }
}
