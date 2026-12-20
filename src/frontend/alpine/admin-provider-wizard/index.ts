// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 274

import { asError, } from "../../../utils";
import { showToast, } from "../../ui";
import { t, } from "../i18n";
import {
  deleteSetupProvider,
  fetchSetupChecks,
  listSetupProviders,
  putModelRole,
  rescanProviderSummaries,
  saveSetupProvider,
} from "./api";
import type { PricingPer1M, ProviderPayload, } from "./api";
import { deriveProviderName, MODEL_ROLES, PROVIDER_PRESETS, } from "./presets";
import type { ProviderDescriptor, } from "./presets";

/** True when a base URL points at this machine (mirrors isLoopbackBaseUrl on the server). */
function isLoopbackUrl(baseUrl: string,): boolean {
  try {
    const host = new URL(baseUrl,).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

/** Parse one pricing input: empty = omitted, non-negative finite = value, else invalid. */
function parsePricingComponent(raw: string,): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") { return undefined; }
  const value = Number(trimmed,);
  return Number.isFinite(value,) && value >= 0 ? value : null;
}

/**
 * Serialize the pricing inputs: null = an invalid (negative/non-numeric)
 * entry, {} = all empty (omit `pricingPer1M` from the payload).
 */
function pricingFromWizard(
  wizard: { pricingInput: string; pricingOutput: string; pricingCacheWrite: string; pricingCacheRead: string },
): PricingPer1M | null {
  const pricing: PricingPer1M = {};
  const components: [keyof PricingPer1M, string,][] = [
    ["input", wizard.pricingInput,],
    ["output", wizard.pricingOutput,],
    ["cacheWrite", wizard.pricingCacheWrite,],
    ["cacheRead", wizard.pricingCacheRead,],
  ];

  for (const [key, raw,] of components) {
    const value = parsePricingComponent(raw,);
    if (value === null) { return null; }
    if (value !== undefined) { pricing[key] = value; }
  }

  return pricing;
}

/** State of the two-screen provider connection wizard. */
export interface ProviderWizardState {
  open: boolean;
  step: 1 | 2;
  preset: string;
  name: string;
  label: string;
  baseUrl: string;
  model: string;
  /** Which provider family the save materializes — set by the preset picker. */
  kind: string;
  apiKey: string;
  setDefault: boolean;
  /** Whether users may route their own BYO keys to this provider. */
  allowUserApiKey: boolean;
  /** Pricing inputs ($/1M tokens) as typed; empty = unknown/omitted. */
  pricingInput: string;
  pricingOutput: string;
  pricingCacheWrite: string;
  pricingCacheRead: string;
  hasStoredKey: boolean;
  saving: boolean;
  error: string;
  savedName: string;
  testing: boolean;
  testStatus: string;
  testError: string;
  role: string;
  roleProvider: string;
  roleModel: string;
  roleSaving: boolean;
  providers: ProviderDescriptor[];
  setupHints: string[];
  /** Name of the provider whose delete button is armed, awaiting the confirm click. */
  pendingDelete: string | null;
}

/**
 * The scope the slice's methods run against.
 *
 * Alpine evaluates template expressions with `this` bound to the page scope
 * proxy, so the state is read and written through `this` — the host pattern
 * admin-import-wizard.ts and admin-classifier-vocab.ts use. Writing to a
 * closed-over object instead bypasses Alpine's reactive proxy: the value
 * changes but the template never re-renders.
 */
export interface ProviderWizardScope {
  wizard: ProviderWizardState;
  loadProviders(): Promise<void>;
  loadSetupState(): Promise<void>;
  /** Admin page members the wizard borrows from the surrounding scope. */
  openImportWizard?: () => void;
  showTab?: (tab: string,) => void;
}

/** The slice spread into the admin page state. */
export interface ProviderWizardSlice {
  wizard: ProviderWizardState;
  providerPresets: typeof PROVIDER_PRESETS;
  providerRoles: typeof MODEL_ROLES;
  openProviderWizard(this: ProviderWizardScope,): void;
  closeWizard(this: ProviderWizardScope,): void;
  selectPreset(this: ProviderWizardScope, presetId: string,): void;
  editProvider(this: ProviderWizardScope, name: string,): void;
  saveProvider(this: ProviderWizardScope,): Promise<void>;
  deleteProvider(this: ProviderWizardScope, name: string,): Promise<void>;
  loadProviders(this: ProviderWizardScope,): Promise<void>;
  loadSetupState(this: ProviderWizardScope,): Promise<void>;
  testConnection(this: ProviderWizardScope,): Promise<void>;
  saveWizardRole(this: ProviderWizardScope,): Promise<void>;
  openImportInstead(this: ProviderWizardScope,): void;
}

/**
 * Build the provider connection wizard slice.
 *
 * Screen 1 connects a provider (POST /api/v1/admin/setup/providers), screen 2 tests it
 * through the existing rescan route and assigns a default model role. Every step is
 * skippable; the wizard can be re-entered from the admin page at any time.
 * @returns A fresh slice with its own wizard state.
 */
export function createProviderWizard(): ProviderWizardSlice {
  const state: ProviderWizardState = {
    open: false,
    step: 1,
    preset: "custom",
    name: "",
    label: "",
    baseUrl: "",
    model: "",
    kind: "openai-compatible",
    apiKey: "",
    setDefault: false,
    allowUserApiKey: true,
    pricingInput: "",
    pricingOutput: "",
    pricingCacheWrite: "",
    pricingCacheRead: "",
    hasStoredKey: false,
    saving: false,
    error: "",
    savedName: "",
    testing: false,
    testStatus: "",
    testError: "",
    role: "main",
    roleProvider: "",
    roleModel: "",
    roleSaving: false,
    providers: [],
    setupHints: [],
    pendingDelete: null,
  };

  return {
    wizard: state,
    providerPresets: PROVIDER_PRESETS,
    providerRoles: MODEL_ROLES,

    openProviderWizard(this: ProviderWizardScope,): void {
      this.wizard.open = true;
      this.wizard.step = 1;
      this.wizard.preset = "custom";
      this.wizard.name = "";
      this.wizard.label = "";
      this.wizard.baseUrl = "";
      this.wizard.model = "";
      this.wizard.kind = "openai-compatible";
      this.wizard.apiKey = "";
      this.wizard.setDefault = false;
      this.wizard.allowUserApiKey = true;
      this.wizard.pricingInput = "";
      this.wizard.pricingOutput = "";
      this.wizard.pricingCacheWrite = "";
      this.wizard.pricingCacheRead = "";
      this.wizard.hasStoredKey = false;
      this.wizard.error = "";
      this.wizard.savedName = "";
      this.wizard.testStatus = "";
      this.wizard.testError = "";
      this.wizard.role = "main";
      this.wizard.roleProvider = "";
      this.wizard.roleModel = "";
      void this.loadProviders();
      void this.loadSetupState();
    },

    closeWizard(this: ProviderWizardScope,): void {
      this.wizard.open = false;
      this.wizard.apiKey = "";
      this.wizard.pendingDelete = null;
    },

    selectPreset(this: ProviderWizardScope, presetId: string,): void {
      this.wizard.preset = presetId;
      if (presetId === "custom") {
        this.wizard.name = "";
        this.wizard.label = "";
        return;
      }

      const preset = PROVIDER_PRESETS.find((p,) => p.id === presetId);
      if (!preset) { return; }
      this.wizard.name = preset.id;
      this.wizard.label = preset.label;
      this.wizard.baseUrl = preset.baseUrl;
      this.wizard.model = preset.model;
      this.wizard.kind = preset.kind;
      // Local servers must never receive a user's BYO key.
      this.wizard.allowUserApiKey = !isLoopbackUrl(preset.baseUrl,);
    },

    editProvider(this: ProviderWizardScope, name: string,): void {
      const provider = this.wizard.providers.find((p,) => p.name === name);
      if (!provider) { return; }
      const preset = PROVIDER_PRESETS.find((p,) => p.baseUrl === provider.baseUrl);
      this.wizard.preset = preset?.id ?? "custom";
      this.wizard.name = provider.name;
      this.wizard.label = provider.label;
      this.wizard.baseUrl = provider.baseUrl;
      this.wizard.model = provider.model;
      this.wizard.kind = provider.kind ?? preset?.kind ?? "openai-compatible";
      this.wizard.apiKey = "";
      this.wizard.hasStoredKey = provider.hasApiKey;
      this.wizard.allowUserApiKey = provider.allowUserApiKey !== false;
      this.wizard.pricingInput = provider.pricingPer1M?.input?.toString() ?? "";
      this.wizard.pricingOutput = provider.pricingPer1M?.output?.toString() ?? "";
      this.wizard.pricingCacheWrite = provider.pricingPer1M?.cacheWrite?.toString() ?? "";
      this.wizard.pricingCacheRead = provider.pricingPer1M?.cacheRead?.toString() ?? "";
      this.wizard.setDefault = false;
      this.wizard.error = "";
      this.wizard.step = 1;
      this.wizard.pendingDelete = null;
    },

    async saveProvider(this: ProviderWizardScope,): Promise<void> {
      const name = this.wizard.name || (this.wizard.baseUrl ? deriveProviderName(this.wizard.baseUrl,) : "");
      if (!name || !this.wizard.baseUrl || !this.wizard.model) {
        this.wizard.error = t("admin.providerWizard.missingFields",);
        return;
      }

      const payload: ProviderPayload = {
        name,
        label: this.wizard.label || name,
        baseUrl: this.wizard.baseUrl,
        model: this.wizard.model,
        setDefault: this.wizard.setDefault,
        allowUserApiKey: this.wizard.allowUserApiKey,
      };

      // The backend defaults an absent kind to openai-compatible — only the
      // native families travel the wire, so the default payload shape is
      // untouched.
      if (this.wizard.kind !== "openai-compatible") { payload.kind = this.wizard.kind; }

      if (this.wizard.apiKey !== "") { payload.apiKey = this.wizard.apiKey; }

      const pricing = pricingFromWizard(this.wizard,);
      if (pricing === null) {
        this.wizard.error = t("admin.providerWizard.pricingInvalid",);
        return;
      }

      if (Object.keys(pricing,).length > 0) { payload.pricingPer1M = pricing; }
      this.wizard.saving = true;
      this.wizard.error = "";
      try {
        const provider = await saveSetupProvider(payload,);
        this.wizard.apiKey = "";
        this.wizard.savedName = provider.name;
        this.wizard.roleProvider = provider.name;
        this.wizard.roleModel = provider.model;
        this.wizard.step = 2;
        showToast("success", t("toasts.providerSaved",),);
        await this.loadProviders();
      } catch (err) {
        const status = (err as { status?: number }).status;
        this.wizard.error = asError(err,).message || t("toasts.failed",);
        if (status !== 400) { showToast("error", t("toasts.networkError",),); }
      } finally {
        this.wizard.saving = false;
      }
    },

    async deleteProvider(this: ProviderWizardScope, name: string,): Promise<void> {
      // Two-step confirm: the first click only arms the row, the second one deletes.
      if (this.wizard.pendingDelete !== name) {
        this.wizard.pendingDelete = name;
        return;
      }

      this.wizard.pendingDelete = null;
      this.wizard.error = "";
      try {
        await deleteSetupProvider(name,);
        showToast("success", t("toasts.providerDeleted",),);
        await this.loadProviders();
      } catch (err) {
        this.wizard.error = asError(err,).message || t("toasts.failed",);
        showToast("error", this.wizard.error,);
      }
    },

    async loadProviders(this: ProviderWizardScope,): Promise<void> {
      try {
        this.wizard.providers = await listSetupProviders();
      } catch (err) {
        this.wizard.error = asError(err,).message || t("toasts.networkError",);
      }
    },

    async loadSetupState(this: ProviderWizardScope,): Promise<void> {
      try {
        const checks = await fetchSetupChecks();
        this.wizard.setupHints = checks.filter((c,) => !c.ok).map((c,) => c.hint ?? c.id);
      } catch (err) {
        this.wizard.error = asError(err,).message || t("toasts.networkError",);
      }
    },

    async testConnection(this: ProviderWizardScope,): Promise<void> {
      this.wizard.testing = true;
      this.wizard.testError = "";
      try {
        const summaries = await rescanProviderSummaries();
        const summary = summaries.find((p,) => p.name === this.wizard.savedName);
        if (!summary) {
          this.wizard.testStatus = "error";
          this.wizard.testError = t("toasts.failedRescanProviders",);
          return;
        }

        this.wizard.testStatus = summary.status;
        this.wizard.testError = summary.error ?? "";
        // The rescan refreshed the server's provider health cache, so the
        // setup-state checks answer differently now — re-read them and let
        // the wizard show the transition (the provider hint clears).
        await this.loadSetupState();
      } catch (err) {
        this.wizard.testStatus = "error";
        this.wizard.testError = asError(err,).message || t("toasts.networkError",);
      } finally {
        this.wizard.testing = false;
      }
    },

    async saveWizardRole(this: ProviderWizardScope,): Promise<void> {
      if (!this.wizard.roleProvider || !this.wizard.roleModel) { return; }
      this.wizard.roleSaving = true;
      try {
        await putModelRole(this.wizard.role, this.wizard.roleProvider, this.wizard.roleModel,);
        // The role resolves now — re-read the setup state so the "missing"
        // hints drop the model-role entry.
        await this.loadSetupState();
        showToast("success", t("toasts.roleUpdatedFor", { role: this.wizard.role, },),);
      } catch (err) {
        showToast("error", asError(err,).message || t("toasts.networkError",),);
      } finally {
        this.wizard.roleSaving = false;
      }
    },

    openImportInstead(this: ProviderWizardScope,): void {
      this.wizard.open = false;
      this.wizard.apiKey = "";
      this.openImportWizard?.();
      this.showTab?.("system",);
    },
  };
}
