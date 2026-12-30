// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Redacted admin profile CRUD actions and row shaping for the harness tab.
 * Split from `admin-harness-settings.ts` to keep that slice inside its code
 * budget. No command, env or credential field is ever constructed here.
 */
import { safeResponseJson, } from "../../utils";
import {
  harnessThrownMessage,
  JSON_HEADERS,
  log,
  SETTINGS_URL,
} from "./admin-harness-detail";
import {
  HarnessSettingsNullable,
  type HarnessSettingsView,
} from "./admin-harness-schema";
import type {
  HarnessProfileRow,
  HarnessSettingsState,
} from "./admin-harness-settings";
import { t, } from "./i18n";
import { safeJsonStringify, } from "./json";
import { parseOr, } from "./validation";

/**
 * Rebuild the rows model from a decoded settings payload.
 * @param state - Live tab state (mutated in place)
 * @param data - decoded `GET /harness/settings` body
 * @returns {void}
 */
export function applySettings(state: HarnessSettingsState, data: HarnessSettingsView,): void {
  state.harnessSettingsEnabled = data.enabled;
  state.harnessBootEnabled = data.bootEnabled ?? false;
  state.harnessRuntimeComposed = data.runtimeComposed ?? false;
  state.harnessRestartRequired = data.restartRequired ?? false;
  // Optional wire field: absent means off, never silently enable a dangerous tier.
  state.harnessRepoAccessEnabled = data.repoAccessEnabled ?? false;
  state.harnessProfileRows = buildProfileRows(data.profiles,);
}

/**
 * Shape the wire profiles into table rows: one pre-translated badge per
 * usage class, with `local`/`api` visibly flagged ungated.
 * @param profiles - profiles from the settings response
 * @returns {HarnessProfileRow[]} rows the table renders
 */
export function buildProfileRows(profiles: HarnessSettingsView["profiles"],): HarnessProfileRow[] {
  return profiles.map((p,) => ({
    name: p.name,
    flavor: p.flavor,
    authMode: p.authMode ?? "",
    usageBadges: p.usageClasses.map((value,) => ({
      value,
      label: t(`harness.usage.${value}`,),
      ungated: value !== "subscription-backed",
    })),
    noteKey: p.noteKey,
    subscriptionBacked: p.subscriptionBacked,
    restriction: p.restriction ?? "unrestricted-api",
    acknowledged: p.tosGrayzoneAcknowledged,
    nonprogrammingAcknowledged: p.nonprogrammingTosAcknowledged ?? false,
    tosUses: (p.tosUses ?? []).map((u,) => ({
      use: u.use,
      verdict: u.verdict,
      acknowledged: u.acknowledged,
      ackKey: u.ackKey,
      ...(u.noteKey !== undefined ? { noteKey: u.noteKey, } : {}),
    })),
    availability: p.availability,
    enabled: p.enabled ?? true,
    fileCommandRequired: p.fileCommandRequired ?? false,
  }));
}

/** Redacted form values sent to the profile CRUD endpoints. */
interface HarnessProfileFormChanges {
  flavor?: string;
  transport?: "acp";
  authMode?: string;
  tiers?: Record<string, { model: string; capabilities: string[] }>;
}

/** Options for the shared CRUD request helper. */
interface HarnessProfileCrudOptions {
  method: "POST" | "PUT" | "DELETE";
  path: string;
  body?: { action: string; name: string; changes?: HarnessProfileFormChanges };
  errorKey: string;
}

/**
 * Send one profile CRUD request and re-apply the returned settings view.
 * @param state - Live tab state (mutated in place)
 * @param options - method, path, redacted body and error locale key
 * @returns {Promise<void>}
 */
async function sendHarnessProfileCrud(
  state: HarnessSettingsState,
  options: HarnessProfileCrudOptions,
): Promise<void> {
  state.harnessProfileCrudBusy = true;
  state.harnessProfileFormError = "";
  state.harnessSettingsError = "";
  try {
    const payload = options.body === undefined ? null : safeJsonStringify(options.body,);
    if (payload !== null && !payload.ok) { throw payload.error; }
    const res = await apiFetch(options.path, {
      ...JSON_HEADERS,
      method: options.method,
      ...(payload === null ? {} : { body: payload.value, }),
    },);

    const data = parseOr(HarnessSettingsNullable, await safeResponseJson(res,), null, () => {
      showToast("error", t("harness.errorShape",),);
    },);

    if (data === null) {
      state.harnessProfileFormError = t("harness.errorShape",);
      return;
    }

    applySettings(state, data,);
  } catch (error) {
    log.warn("Harness profile CRUD failed", { error: String(error,), },);
    state.harnessProfileFormError = harnessThrownMessage(error, options.errorKey,);
  } finally {
    state.harnessProfileCrudBusy = false;
  }
}

/**
 * Open the add form with empty redacted fields.
 * @param state - Live tab state (mutated in place)
 * @returns {void}
 */
export function openHarnessProfileAdd(state: HarnessSettingsState,): void {
  state.harnessProfileEditingName = "";
  state.harnessProfileFormName = "";
  state.harnessProfileFormFlavor = "omp";
  state.harnessProfileFormAuthMode = "";
  state.harnessProfileFormModel = "";
  state.harnessProfileFormError = "";
  state.harnessProfileFormOpen = true;
}

/**
 * Open the edit form for one row. The tier model is optional: a blank field
 * keeps the file-backed model, so no credential-shaped field enters the UI.
 * @param state - Live tab state (mutated in place)
 * @param name - profile row to edit
 * @returns {void}
 */
export function openHarnessProfileEdit(state: HarnessSettingsState, name: string,): void {
  const row = state.harnessProfileRows.find((item,) => item.name === name);
  if (row === undefined) { return; }
  state.harnessProfileEditingName = name;
  state.harnessProfileFormName = name;
  state.harnessProfileFormFlavor = row.flavor;
  state.harnessProfileFormAuthMode = row.authMode;
  state.harnessProfileFormModel = "";
  state.harnessProfileFormError = "";
  state.harnessProfileFormOpen = true;
}

/**
 * Close the add/edit form without sending anything.
 * @param state - Live tab state (mutated in place)
 * @returns {void}
 */
export function closeHarnessProfileForm(state: HarnessSettingsState,): void {
  state.harnessProfileFormOpen = false;
  state.harnessProfileEditingName = "";
  state.harnessProfileFormError = "";
}

/**
 * Save the add/edit form. The path targets the original name on edit; no
 * command, env or credential field is ever constructed here.
 * @param state - Live tab state (mutated in place)
 * @returns {Promise<void>}
 */
export async function saveHarnessProfileForm(state: HarnessSettingsState,): Promise<void> {
  const editing = state.harnessProfileEditingName !== "";
  const name = editing ? state.harnessProfileEditingName : state.harnessProfileFormName.trim();
  if (name === "") {
    state.harnessProfileFormError = t("harness.errorSaveSettings",);
    return;
  }

  const changes: HarnessProfileFormChanges = {};
  const flavor = state.harnessProfileFormFlavor.trim();
  if (flavor !== "") { changes.flavor = flavor; }
  const authMode = state.harnessProfileFormAuthMode.trim();
  if (authMode !== "") { changes.authMode = authMode; }
  if (!editing) { changes.transport = "acp"; }
  const model = state.harnessProfileFormModel.trim();
  if (model !== "") { changes.tiers = { good: { model, capabilities: ["tools",], }, }; }

  await sendHarnessProfileCrud(state, {
    method: editing ? "PUT" : "POST",
    path: editing
      ? `${SETTINGS_URL}/profiles/${encodeURIComponent(name,)}`
      : `${SETTINGS_URL}/profiles`,
    body: { action: editing ? "edit" : "add", name, changes, },
    errorKey: "harness.errorSaveSettings",
  },);

  if (state.harnessProfileFormError === "") { closeHarnessProfileForm(state,); }
}

/**
 * Ask for explicit confirmation before deleting one profile.
 * @param state - Live tab state (mutated in place)
 * @param name - profile row to delete
 * @returns {void}
 */
export function requestHarnessProfileDelete(state: HarnessSettingsState, name: string,): void {
  state.harnessProfileDeleteName = name;
  state.harnessProfileFormError = "";
}

/**
 * Dismiss the delete confirmation without sending anything.
 * @param state - Live tab state (mutated in place)
 * @returns {void}
 */
export function cancelHarnessProfileDelete(state: HarnessSettingsState,): void {
  state.harnessProfileDeleteName = "";
}

/**
 * Delete the confirmed profile. A failure leaves the modal open so the
 * operator can see the refusal and retry.
 * @param state - Live tab state (mutated in place)
 * @returns {Promise<void>}
 */
export async function confirmHarnessProfileDelete(state: HarnessSettingsState,): Promise<void> {
  const name = state.harnessProfileDeleteName;
  if (name === "") { return; }
  await sendHarnessProfileCrud(state, {
    method: "DELETE",
    path: `${SETTINGS_URL}/profiles/${encodeURIComponent(name,)}`,
    errorKey: "harness.errorSaveSettings",
  },);

  if (state.harnessProfileFormError === "") {
    state.harnessProfileDeleteName = "";
    if (state.harnessProfileEditingName === name) { closeHarnessProfileForm(state,); }
  }
}
