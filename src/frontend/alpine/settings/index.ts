// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { uiSettingDefaults, } from "../../../../packages/core/src/config/sections/user-settings";
import { api, } from "./api";
import { backup, } from "./backup";
import { byok, } from "./byok";
import { chat, } from "./chat";
import { general, } from "./general";
import { keynav, } from "./keynav";
import { quota, } from "./quota";
import { restartBanner, } from "./restart-banner";
import type { LocaleInfoArray, QuotaGaugeResource, SettingsState, WorkflowCatalogEntry, } from "./types";
import { workflows, } from "./workflows";

settingsPage = function(): Partial<SettingsState> & ThisType<SettingsState> {
  return {
    activeTab: "general",
    locales: [] as LocaleInfoArray,
    localInferenceOptIn: false,
    workflowUseCases: [] as WorkflowCatalogEntry[],
    providerList: [] as { name: string; label: string; status: string }[],
    providerListNotice: "",
    apiTestNotice: "",
    apiTestOk: false,
    confirmDeleteText: "",
    saving: false,
    loaded: false,
    quotaResources: [] as QuotaGaugeResource[],
    quotaIsAdmin: false,
    quotaNotice: "",
    backupReport: [],
    backupNotice: "",
    nsfwConsent: null as null | {
      nsfwEnabled: boolean;
      maxRating: string;
      accessStatus: string;
      shadowNsfw: boolean;
      nsfwBlurMedia: boolean;
      blockReason: string | null;
    },
    pendingRestartKeys: [],
    pendingRestartBannerDismissed: false,
    ...(uiSettingDefaults() as Partial<SettingsState>),
    ...general(),
    ...chat(),
    ...api(),
    ...byok(),
    ...quota(),
    ...backup(),
    ...restartBanner(),
    ...keynav(),
    ...workflows(),
  };
};
