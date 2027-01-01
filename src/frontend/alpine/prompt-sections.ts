// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Token-per-section prompt explorer for chat settings.
 *
 * Loads only section metrics from GET /api/v1/chats/:id/prompt-sections;
 * prompt assembly stays server-side.
 */
import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";

/** One section measurement; never prompt text. */
export interface PromptSectionMetric {
  name: string;
  chars: number;
  tokens: number;
  dropped: boolean;
}

/** Prompt section explorer payload. */
export interface PromptSectionMetrics {
  sections: PromptSectionMetric[];
  total: number;
  budget: number;
}

/** Alpine mixin state/methods for the prompt section explorer. */
export interface PromptSectionsState {
  _promptSections: PromptSectionMetrics | null;
  _promptSectionsLoading: boolean;
  _promptSectionsError: string | null;
  _promptSectionsChatId: string | null;
  _promptSectionsRequestId: number;
  loadPromptSections(chatId?: string,): Promise<void>;
}

/** Host requirements used inside the mixin methods. */
interface PromptSectionsHost extends PromptSectionsState {
  activeChat: string | null;
}

function isPromptSectionMetric(value: unknown,): value is PromptSectionMetric {
  if (typeof value !== "object" || value === null) { return false; }
  const record = value as Record<string, unknown>;
  return typeof record.name === "string" &&
    typeof record.chars === "number" &&
    typeof record.tokens === "number" &&
    typeof record.dropped === "boolean";
}

function isPromptSectionMetrics(value: unknown,): value is PromptSectionMetrics {
  if (typeof value !== "object" || value === null) { return false; }
  const record = value as Record<string, unknown>;
  return typeof record.total === "number" &&
    typeof record.budget === "number" &&
    Array.isArray(record.sections,) &&
    record.sections.every(isPromptSectionMetric,);
}

function toPromptSectionMetrics(data: unknown,): PromptSectionMetrics | null {
  if (!isPromptSectionMetrics(data,)) { return null; }
  return {
    sections: data.sections.map((section,) => ({
      name: section.name,
      chars: section.chars,
      tokens: section.tokens,
      dropped: section.dropped,
    })),
    total: data.total,
    budget: data.budget,
  };
}

export const promptSections: PromptSectionsState & ThisType<PromptSectionsHost> = {
  _promptSections: null,
  _promptSectionsLoading: false,
  _promptSectionsError: null,
  _promptSectionsChatId: null,
  _promptSectionsRequestId: 0,

  async loadPromptSections(chatId?: string,): Promise<void> {
    const id = chatId ?? this.activeChat;
    // Suppress only a duplicate load for the chat already in flight; a load for
    // another chat must proceed so switching chats never drops the new request.
    if (!id || (this._promptSectionsLoading && this._promptSectionsChatId === id)) { return; }
    const requestId = ++this._promptSectionsRequestId;

    this._promptSectionsLoading = true;
    this._promptSectionsError = null;
    this._promptSectionsChatId = id;

    try {
      const res = await apiFetch(`/api/v1/chats/${id}/prompt-sections`, {
        headers: { Accept: "application/json", },
      },);

      // A newer request owns the state now; discard this stale response.
      if (this._promptSectionsRequestId !== requestId) { return; }

      if (!res.ok) {
        this._promptSections = null;
        this._promptSectionsError = t("chat.promptSections.error",);
        return;
      }

      const metrics = toPromptSectionMetrics(await safeResponseJson(res,),);
      if (!metrics) { throw new Error("Malformed prompt sections response",); }
      if (this._promptSectionsRequestId !== requestId) { return; }
      if (this.activeChat !== id) { return; }
      this._promptSections = metrics;
    } catch {
      if (this._promptSectionsRequestId === requestId) {
        this._promptSections = null;
        this._promptSectionsError = t("chat.promptSections.error",);
      }
    } finally {
      if (this._promptSectionsRequestId === requestId) {
        this._promptSectionsLoading = false;
      }
    }
  },
};
