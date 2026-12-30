// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness tab settings row/state types and empty state factory. Split out
 * of `admin-harness-settings.ts` (re-exported there) to keep the store
 * module under the per-file code-line budget.
 */
import { type HarnessAvailabilityView, } from "./admin-harness-schema";

/** One usage-class badge: label + whether the class is ungated (not ToS-limited). */
export interface HarnessUsageClassBadge {
  /** The raw class value (`subscription-backed` / `local` / `api`). */
  value: string;
  /** Translated badge label. */
  label: string;
  /** True for `local`/`api` — visibly marked ungated / not ToS-limited. */
  ungated: boolean;
}

/** One use-class checklist row of a profile. */
export interface HarnessUseRow {
  use: string;
  /** `allowed` | `denied` (never ackable) | `unknown` (ackable). */
  verdict: string;
  acknowledged: boolean;
  /** Exact store key a toggle writes: `<matrixVersion>:<profile>:<use>`. */
  ackKey: string;
  /** Locale key of the per-use notice, when the matrix has one. */
  noteKey?: string;
}

/** One row of the configured-profiles table. */
export interface HarnessProfileRow {
  name: string;
  flavor: string;
  /** Proven auth mode from the wire ("" = flavor default). */
  authMode: string;
  /** Badge per usage class, in matrix order. */
  usageBadges: HarnessUsageClassBadge[];
  /** Locale key of the provider ToS note (rendered via `t(noteKey)`). */
  noteKey: string;
  subscriptionBacked: boolean;
  /** Non-programming restriction from the wire (absent = unrestricted). */
  restriction: string;
  acknowledged: boolean;
  /** Non-programming ToS acknowledgement currently in force. */
  nonprogrammingAcknowledged: boolean;
  /** Per-use ToS checklist (empty for cached clients). */
  tosUses: HarnessUseRow[];
  /** Binary availability verdict from the canonical settings wire type. */
  availability: HarnessAvailabilityView;
  /** Admin activation intent; drafts stay disabled until a file command exists. */
  enabled: boolean;
  /** True when the profile has no file-backed command. */
  fileCommandRequired: boolean;
}

/** Settings state the tab owns inside `adminHarness`. */
export interface HarnessSettingsState {
  harnessSettingsEnabled: boolean;
  /** Boot-time file-config enable flag (distinct from the live admin override). */
  harnessBootEnabled: boolean;
  /** Whether boot composed a runtime; false means registering enable needs restart. */
  harnessRuntimeComposed: boolean;
  /** Effective enable is on but no boot-composed runtime exists yet. */
  harnessRestartRequired: boolean;
  /** Canonical wire field for the repo-access tier (written via the PUT in `admin-harness-settings.ts`). */
  harnessRepoAccessEnabled: boolean;
  /** Whether the dangerous repo-access confirmation modal is visible. */
  harnessRepoAccessModalOpen: boolean;
  /** Target repo-access value held while the confirmation modal is open. */
  harnessRepoAccessIntent: boolean;
  harnessProfileRows: HarnessProfileRow[];
  loadingHarnessSettings: boolean;
  harnessSettingsError: string;
  /** Toggle position while the confirmation modal is open (never silently applied). */
  harnessToggleIntent: boolean;
  /** Whether the ToS confirmation modal is visible. */
  harnessAckModalOpen: boolean;
  /** Modal checkbox: also grant non-programming use on confirm (default off). */
  harnessNonprogrammingAckIntent: boolean;
  /** True while a settings save is in flight (confirm button disabled). */
  savingHarnessSettings: boolean;
  /** Add/edit form state — redacted fields only, never a command or credential. */
  harnessProfileFormOpen: boolean;
  harnessProfileEditingName: string;
  harnessProfileFormName: string;
  harnessProfileFormFlavor: string;
  harnessProfileFormAuthMode: string;
  harnessProfileFormModel: string;
  harnessProfileFormError: string;
  /** Name waiting for an explicit delete confirmation (empty = none). */
  harnessProfileDeleteName: string;
  /** True while a profile CRUD request is in flight. */
  harnessProfileCrudBusy: boolean;
}

/** Empty settings state: nothing loaded, nothing enabled (no silent default-on). */
export function emptyHarnessSettingsState(): HarnessSettingsState {
  return {
    harnessSettingsEnabled: false,
    harnessBootEnabled: false,
    harnessRuntimeComposed: false,
    harnessRestartRequired: false,
    harnessRepoAccessEnabled: false,
    harnessRepoAccessModalOpen: false,
    harnessRepoAccessIntent: false,
    harnessProfileRows: [],
    loadingHarnessSettings: false,
    harnessSettingsError: "",
    harnessToggleIntent: false,
    harnessAckModalOpen: false,
    harnessNonprogrammingAckIntent: false,
    savingHarnessSettings: false,
    harnessProfileFormOpen: false,
    harnessProfileEditingName: "",
    harnessProfileFormName: "",
    harnessProfileFormFlavor: "omp",
    harnessProfileFormAuthMode: "",
    harnessProfileFormModel: "",
    harnessProfileFormError: "",
    harnessProfileDeleteName: "",
    harnessProfileCrudBusy: false,
  };
}
