// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { LocaleInfo, } from "../../i18n";
import type { ShortcutEntry, } from "../shortcuts";

export type { LocaleInfo, };

/** */
export type LocaleInfoArray = LocaleInfo[];

export interface QuotaGaugeDimension {
  key: string;
  used: number;
  ceiling: number | null;
}

export interface QuotaGaugeResource {
  id: string;
  provider: string;
  type: string;
  status: string;
  overQuota: boolean;
  dimensions: QuotaGaugeDimension[];
}

export interface NsfwConsent {
  nsfwEnabled: boolean;
  maxRating: string;
  accessStatus: string;
  shadowNsfw: boolean;
  nsfwBlurMedia: boolean;
  blockReason: string | null;
}

/** One selectable workflow id for a use case. */
export interface WorkflowSelectionOption {
  id: string;
  label: string;
}

/** One use-case row from GET /api/v1/workflow-selections. */
export interface WorkflowCatalogEntry {
  useCase: string;
  selected: string;
  supported: WorkflowSelectionOption[];
}

/** One stored BYOK key row — the secret is never returned by the API. */
export interface ByokKeyRow {
  provider_name: string;
  created_at: string;
  updated_at: string;
}

/**
 * Full shape of the settings page Alpine component. Sub-modules
 * (general/chat/api) are typed `Partial<SettingsState> & ThisType<SettingsState>`
 * and composed in index.ts, so each part sees the whole `this`.
 */
export interface SettingsState {
  activeTab: string;
  displayName: string;
  birthDate: string;
  theme: string;
  /** UI language: a supported locale id, or "auto" to follow the browser. */
  locale: string;
  /** Preferred content/translation language (users.settings.contentLocale; "" = unset). */
  contentLocale: string;
  locales: LocaleInfoArray;
  enterToSend: boolean;
  autoScroll: boolean;
  inlinePreview: boolean;
  tablesAsCards: boolean;
  localInferenceOptIn: boolean;
  detailLevel: string;
  provider: string;
  providerList: { name: string; label: string; status: string }[];
  /** Why the provider list is unavailable; empty when it loaded. */
  providerListNotice: string;
  apiTestNotice: string;
  apiTestOk: boolean;
  apiKey: string;

  /** Per-provider BYOK store; secrets are never held in page state. */
  byokKeys: ByokKeyRow[];
  byokProviderChoices: string[];
  byokProvider: string;
  byokSecret: string;
  byokNotice: string;
  byokError: string;
  byokLoading: boolean;
  byokSaving: boolean;
  /** Provider awaiting an explicit delete confirmation; null when none. */
  byokPendingDelete: string | null;
  apiEndpoint: string;
  model: string;
  maxTokens: number;
  temperature: number;
  confirmDeleteText: string;
  saving: boolean;
  loaded: boolean;
  nsfwConsent: NsfwConsent | null;
  quotaResources: QuotaGaugeResource[];
  quotaIsAdmin: boolean;
  quotaNotice: string;
  backupEnabled: boolean;
  backupTypes: Record<string, boolean>;
  backupReport: {
    backupId: string;
    resourceId: string;
    resourceType: string;
    status: string;
    action: string;
    detail: string;
  }[];
  backupNotice: string;

  workflowUseCases: WorkflowCatalogEntry[];
  /** Per-use-case chosen workflow id; persisted in users.settings. */
  workflowSelections: Record<string, string>;

  // Restart-required banner (TASK-restart-required-indicator-on-system-config-changes)
  pendingRestartKeys: string[];
  pendingRestartBannerDismissed: boolean;

  // Keyboard shortcut editor (keynav submodule, opt-in via the `keynav` flag)
  keynavEnabled: boolean;
  keymap: ShortcutEntry[];
  rebindingAction: string;
  rebindAwaitSecond: boolean;
  keynavError: string;
  loadPendingRestart(): Promise<void>;
  hasPendingRestart(): boolean;
  dismissRestartBanner(): void;
  init(): Promise<void>;
  loadLocales(): Promise<void>;
  loadSettings(): Promise<void>;
  loadProviders(): Promise<void>;
  loadNsfwConsent(): Promise<void>;
  nsfwRestrictionText(): string;
  onNsfwBlurChange(): Promise<void>;
  saveNsfwPrefs(patch: { nsfwEnabled?: boolean; maxRating?: string; nsfwBlurMedia?: boolean },): Promise<void>;
  onNsfwEnabledChange(): Promise<void>;
  onNsfwMaxRatingChange(): Promise<void>;
  saveGeneral(): Promise<void>;
  onLocaleChange(): Promise<void>;
  onContentLocaleChange(): Promise<void>;
  exportAllData(): Promise<void>;
  importChats(event: Event,): Promise<void>;
  onConfirmDeleteInput(): void;
  deleteAllData(): Promise<void>;

  saveChat(): Promise<void>;

  loadWorkflowSelections(): Promise<void>;
  onWorkflowChange(useCase: string, workflowId: string,): Promise<void>;
  workflowUseCaseLabel(useCase: string,): string;

  saveApi(): Promise<void>;
  testConnection(): Promise<void>;
  persistSettings(payload: Record<string, unknown>,): Promise<void>;
  clearApiKey(): void;
  onProviderChange(): void;
  onTempInput(): void;

  loadByokKeys(): Promise<void>;
  loadByokProviderChoices(): Promise<void>;
  saveByokKey(): Promise<void>;
  requestByokDelete(provider: string,): void;
  cancelByokDelete(): void;
  deleteByokKey(): Promise<void>;

  loadKeymapSection(): void;
  toggleKeyboardNav(enabled: boolean,): void;
  startRebind(action: string,): void;
  cancelRebind(): void;
  handleRebindKeydown(e: KeyboardEvent,): void;
  resetKeymapToDefaults(): void;
  actionLabel(action: string,): string;

  loadQuotaState(): Promise<void>;
  quotaPercent(used: number, ceiling: number | null,): number;
  notifyQuotaExceeded(error: { name?: string; kind?: string; limit?: number },): void;
  overrideQuota(resourceId: string,): Promise<void>;
  loadBackupPrefs(): Promise<void>;
  toggleBackup(enabled: boolean,): Promise<void>;
  toggleBackupType(type: string,): Promise<void>;
  saveBackupPrefs(): Promise<void>;
  refreshBackupDashboard(
    locals: { backupId?: string; resourceId: string; resourceType: string; contentHash: string; version: number }[],
  ): Promise<void>;
  recoverBackup(backupId: string,): Promise<void>;
}
