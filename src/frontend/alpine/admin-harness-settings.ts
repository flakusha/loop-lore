// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 264

/**
 * Harness tab settings/profiles slice — the admin settings store read side
 * (TASK-harness-provider-tos-usage-class-matrix).
 *
 * Split out of `admin-harness.ts` like `admin-harness-detail`/-files: this
 * module owns the `/api/v1/harness/settings` fetch, the per-profile row
 * shaping (usage-class badges arrive pre-formatted so markup does no
 * formatting), and — with the ToS acknowledgement ticket — the enable
 * toggle + confirmation modal state machine.
 *
 * A settings failure is classified independently of runs/stats: the panel
 * shows the settings error inline without blanking the telemetry tables.
 */
import { safeResponseJson, } from "../../utils";
import { harnessFailure, harnessThrownMessage, JSON_HEADERS, log, SETTINGS_URL, } from "./admin-harness-detail";
import { applySettings, } from "./admin-harness-profile-crud";
import {
  type HarnessAvailabilityView,
  HarnessSettingsNullable,
} from "./admin-harness-schema";
import { FocusPortal, trapFocus, } from "./focus";
import { t, } from "./i18n";
import { safeJsonStringify, } from "./json";
import { parseOr, } from "./validation";
export {
  applySettings,
  buildProfileRows,
  cancelHarnessProfileDelete,
  closeHarnessProfileForm,
  confirmHarnessProfileDelete,
  openHarnessProfileAdd,
  openHarnessProfileEdit,
  requestHarnessProfileDelete,
  saveHarnessProfileForm,
} from "./admin-harness-profile-crud";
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
  /** Canonical wire field for the repo-access tier (written via the PUT below). */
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

/**
 * Fetch the settings/profiles view and rebuild the rows model.
 * @param state - Live tab state (mutated in place)
 * @returns {Promise<void>}
 */
export async function loadHarnessSettings(state: HarnessSettingsState,): Promise<void> {
  state.loadingHarnessSettings = true;
  state.harnessSettingsError = "";
  try {
    const res = await apiFetch(SETTINGS_URL, JSON_HEADERS,);
    const failure = await harnessFailure(res, "harness.errorLoadSettings",);
    if (failure !== null) {
      state.harnessProfileRows = [];
      state.harnessSettingsEnabled = false;
      state.harnessRepoAccessEnabled = false;
      state.harnessSettingsError = failure;
      return;
    }

    const data = parseOr(HarnessSettingsNullable, await safeResponseJson(res,), null, () => {
      showToast("error", t("harness.errorShape",),);
    },);

    if (data === null) {
      state.harnessRepoAccessEnabled = false;
      state.harnessSettingsError = t("harness.errorShape",);
      return;
    }

    applySettings(state, data,);
  } catch (error) {
    log.warn("Harness settings request failed", { error: String(error,), },);
    state.harnessSettingsError = harnessThrownMessage(error, "harness.errorLoadSettings",);
  } finally {
    state.loadingHarnessSettings = false;
  }
}

/**
 * Any subscription-backed profile in the current rows? The enable toggle is
 * gated by the ToS confirmation modal exactly when the answer is yes —
 * local/API-only setups enable without a modal (they are not ToS-limited).
 * @param state - Live tab state
 * @returns {boolean} true when at least one profile is subscription-backed.
 */
export function hasSubscriptionBacked(state: HarnessSettingsState,): boolean {
  return state.harnessProfileRows.some((row,) => row.subscriptionBacked);
}

/** Focus portal for the confirmation modals: remembers the opener and restores it on close. */
const modalPortal = new FocusPortal();
/** Cleanup for the active modal focus trap; null while no modal is open. */
let modalTrapCleanup: (() => void) | null = null;
/** Cancel for the deferred focus install; null once it ran or was released. */
let modalFocusCancel: (() => void) | null = null;

/**
 * Move focus into the just-opened modal and trap Tab there (Escape is
 * handled declaratively in the panel markup). Runs a tick after the open so
 * Alpine has flushed `x-show`; a closed modal or a missing one (tests, other
 * surfaces) is a no-op.
 * @param open - whether the modal is still open
 * @param testId - panel test id of the modal element
 */
function focusModal(open: boolean, testId: string,): void {
  if (!open || typeof document === "undefined") { return; }
  const modal = document.querySelector(`[data-testid="${testId}"]`,);
  if (modal === null || modalTrapCleanup !== null) { return; }
  modalPortal.enter(modal,);
  modalTrapCleanup = trapFocus(modal,);
}

/** Focus a modal on the next tick, returning a cancel for the timer. */
function scheduleModalFocus(open: () => boolean, testId: string,): () => void {
  const timer = setTimeout(() => {
    modalFocusCancel = null;
    focusModal(open(), testId,);
  }, 0,);

  return () => clearTimeout(timer,);
}

/** Release the active modal focus trap and restore the opener (confirm/decline). */
function releaseModalTrap(): void {
  modalFocusCancel?.();
  modalFocusCancel = null;
  modalTrapCleanup?.();
  modalTrapCleanup = null;
  modalPortal.exit();
}

/**
 * Toggle handler: an enable intent on a subscription-backed setup opens the
 * confirmation modal instead of applying (no silent default-on); everything
 * else applies immediately. A disable never needs a modal.
 * @param state - Live tab state (mutated in place)
 * @returns {Promise<void>} resolves after a direct apply (modal path resolves immediately).
 */
export async function onHarnessToggle(state: HarnessSettingsState,): Promise<void> {
  const turningOn = !state.harnessSettingsEnabled;
  if (turningOn && hasSubscriptionBacked(state,)) {
    state.harnessToggleIntent = true;
    state.harnessNonprogrammingAckIntent = false;
    state.harnessAckModalOpen = true;
    modalFocusCancel = scheduleModalFocus(() => state.harnessAckModalOpen, "harness-ack-modal",);
    return;
  }

  await applyHarnessSettings(state, { enabled: turningOn, },);
}

/**
 * Modal confirm: deliberately acknowledge and enable. Sends the requested
 * enable flag plus `true` for every subscription-backed profile — the
 * server replaces the stored ack map, so this is idempotent.
 * @param state - Live tab state (mutated in place)
 * @returns {Promise<void>}
 */
export async function confirmHarnessAck(state: HarnessSettingsState,): Promise<void> {
  const acks: Record<string, boolean> = {};
  const nonprogrammingAcks: Record<string, boolean> = {};
  for (const row of state.harnessProfileRows) {
    if (row.subscriptionBacked) { acks[row.name] = true; }
    if (state.harnessNonprogrammingAckIntent && row.restriction === "coding-plan-restricted") {
      nonprogrammingAcks[row.name] = true;
    }
  }

  await applyHarnessSettings(state, {
    enabled: state.harnessToggleIntent,
    acknowledgements: acks,
    ...(Object.keys(nonprogrammingAcks,).length > 0 ? { nonprogrammingAcknowledgements: nonprogrammingAcks, } : {}),
  },);

  releaseModalTrap();
  state.harnessAckModalOpen = false;
  state.harnessNonprogrammingAckIntent = false;
}

/**
 * Toggle one use-class acknowledgement. `allowed`/`denied` uses are never
 * ackable (the server refuses them too); only `unknown` flips. The PUT sends
 * the exact composite key and re-applies the server view.
 * @param state - Live tab state (mutated in place)
 * @param useRow - the checklist row
 * @returns {Promise<void>}
 */
export async function toggleHarnessUse(state: HarnessSettingsState, useRow: HarnessUseRow,): Promise<void> {
  if (useRow.verdict !== "unknown") { return; }
  await applyHarnessSettings(state, {
    nonprogrammingAcknowledgements: { [useRow.ackKey]: !useRow.acknowledged, },
  },);
}

/**
 * Modal decline: close the modal and send NOTHING — the acknowledgement
 * flag stays unset and the toggle stays off (re-checked on the next
 * `loadHarness` read, which is the source of truth).
 * @param state - Live tab state (mutated in place)
 * @returns {void}
 */
export function declineHarnessAck(state: HarnessSettingsState,): void {
  // Escape reaches this via the panel window handler even when the modal is
  // already closed; declining then must not touch enable state.
  if (!state.harnessAckModalOpen) { return; }
  releaseModalTrap();
  state.harnessAckModalOpen = false;
  state.harnessNonprogrammingAckIntent = false;
  state.harnessToggleIntent = false;
  state.harnessSettingsEnabled = false;
}

/**
 * Repo-access toggle handler: always opens the dangerous-action confirmation
 * modal — flipping either way is never applied silently.
 * @param state - Live tab state (mutated in place)
 * @returns {Promise<void>} resolves immediately (the modal owns the write).
 */
export async function onHarnessRepoAccessToggle(state: HarnessSettingsState,): Promise<void> {
  state.harnessRepoAccessIntent = !state.harnessRepoAccessEnabled;
  state.harnessRepoAccessModalOpen = true;
  modalFocusCancel = scheduleModalFocus(
    () => state.harnessRepoAccessModalOpen,
    "harness-repo-access-modal",
  );
}

/**
 * Repo-access modal confirm: PUT the intended flag through the shared
 * settings patch; the server response refreshes the displayed state.
 * @param state - Live tab state (mutated in place)
 * @returns {Promise<void>}
 */
export async function confirmHarnessRepoAccess(state: HarnessSettingsState,): Promise<void> {
  const intent = state.harnessRepoAccessIntent;
  await applyHarnessSettings(state, { repoAccessEnabled: intent, },);
  releaseModalTrap();
  state.harnessRepoAccessModalOpen = false;
  state.harnessRepoAccessIntent = false;
}

/**
 * Repo-access modal cancel: close the modal and send NOTHING; the displayed
 * state keeps the persisted value.
 * @param state - Live tab state (mutated in place)
 * @returns {void}
 */
export function declineHarnessRepoAccess(state: HarnessSettingsState,): void {
  if (!state.harnessRepoAccessModalOpen) { return; }
  releaseModalTrap();
  state.harnessRepoAccessModalOpen = false;
  state.harnessRepoAccessIntent = false;
}

/**
 * PUT the settings patch and re-apply the returned view. A failure surfaces
 * inline via `harnessSettingsError` without closing the modal.
 * @param state - Live tab state (mutated in place)
 * @param patch - enabled flag and/or replacement acknowledgement map
 * @returns {Promise<void>}
 */
export async function applyHarnessSettings(
  state: HarnessSettingsState,
  patch: {
    enabled?: boolean;
    acknowledgements?: Record<string, boolean>;
    nonprogrammingAcknowledgements?: Record<string, boolean>;
    repoAccessEnabled?: boolean;
  },
): Promise<void> {
  state.savingHarnessSettings = true;
  state.harnessSettingsError = "";
  try {
    const payload = safeJsonStringify(patch,);
    if (!payload.ok) { throw payload.error; }
    const res = await apiFetch(SETTINGS_URL, { ...JSON_HEADERS, method: "PUT", body: payload.value, },);
    const failure = await harnessFailure(res, "harness.errorSaveSettings",);
    if (failure !== null) {
      state.harnessSettingsError = failure;
      state.harnessSettingsEnabled = false;
      return;
    }

    const data = parseOr(HarnessSettingsNullable, await safeResponseJson(res,), null, () => {
      showToast("error", t("harness.errorShape",),);
    },);

    if (data === null) {
      state.harnessSettingsError = t("harness.errorShape",);
      return;
    }

    applySettings(state, data,);
  } catch (error) {
    log.warn("Harness settings save failed", { error: String(error,), },);
    state.harnessSettingsError = harnessThrownMessage(error, "harness.errorSaveSettings",);
  } finally {
    state.savingHarnessSettings = false;
  }
}

/**
 * State + thin action wrappers spread into the admin harness component so the
 * panel can drive the repo-access confirmation modal.
 */
export const repoAccessAdminSlice = {
  harnessRepoAccessModalOpen: false,
  harnessRepoAccessIntent: false,
  async toggleHarnessRepoAccess(this: HarnessSettingsState,): Promise<void> {
    await onHarnessRepoAccessToggle(this,);
  },
  async confirmHarnessRepoAccess(this: HarnessSettingsState,): Promise<void> {
    await confirmHarnessRepoAccess(this,);
  },
  declineHarnessRepoAccess(this: HarnessSettingsState,): void {
    declineHarnessRepoAccess(this,);
  },
};
