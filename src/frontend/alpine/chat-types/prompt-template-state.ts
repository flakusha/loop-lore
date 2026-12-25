// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { PromptTemplateInfo, } from "../types";

/** Per-chat prompt-template preview + override state (chat settings modal). */
export interface ChatPromptTemplateState {
  /** Resolved prompt preview for the settings modal; null until loaded. */
  _promptTemplate: PromptTemplateInfo | null;
  _promptLoading: boolean;
  _promptExpanded: boolean;
  _promptOverrideDraft: string;
  _promptOverrideSaving: boolean;
  _promptOverrideImproving: boolean;
  /** Draft/options for the per-chat prompt-template binding. */
  _promptTemplateIdDraft: string;
  _promptTemplateIdOptions: { id: string; name: string }[];
  _promptTemplateIdSaving: boolean;
  _authorNoteDraft: string;
  _authorNoteSaving: boolean;
  loadPromptTemplate(): Promise<void>;
  savePromptOverride(): Promise<void>;
  improvePromptOverride(): Promise<void>;
  loadPromptTemplateOptions(): Promise<void>;
  savePromptTemplateId(clear?: boolean,): Promise<void>;
  saveAuthorNote(): Promise<void>;
}
