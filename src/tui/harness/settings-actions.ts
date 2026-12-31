// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 260

/**
 * CRUD, repo-access drafting and metrics scraping for the harness settings
 * pane, split out so the pane stays inside the file-size budget. Every write
 * goes through the admin token and repaints through the injected hooks.
 */
import { escapeMarkup, } from "../markup";
import { matchesKey, PiInput, } from "../pi";
import {
  deleteSettingsProfile,
  loadMetricsText,
  type SettingsProfile,
  type SettingsView,
} from "./api";
import { addSettingsProfile, editSettingsProfile, type HarnessProfileChanges, } from "./api-actions";

/** How many metrics sample lines the pane shows. */
const MAX_METRICS = 5;
const PROFILE_FIELDS = ["name", "flavor", "model",] as const;
type ProfileField = (typeof PROFILE_FIELDS)[number];

interface ProfileForm {
  mode: "add" | "edit";
  editingName: string;
  field: ProfileField;
  error: string | null;
}

/** Pane-supplied callbacks so the controller can repaint and apply results. */
export interface HarnessSettingsActionHooks {
  requestRender: () => void;
  onView: (view: SettingsView,) => void;
  onError: (message: string,) => void;
}

/** Draft and one-shot actions for the settings pane's non-patch controls. */
export class HarnessSettingsActions {
  private token: string | undefined;
  /** Armed delete confirmation for one profile name. */
  private confirm: string | null = null;
  /** Armed confirmation before enabling DANGEROUS repo access. */
  private pendingRepoEnable = false;
  /** Repo-access draft; null means untouched since the last reset. */
  private repoAccess: boolean | null = null;
  /** Sample lines from the last metrics scrape (comments skipped). */
  private metricsLines: string[] = [];
  private metricsError: string | null = null;
  /** Open add/edit profile form; null when closed. */
  private form: ProfileForm | null = null;
  /** Redacted field inputs: name, flavor and optional good model only. */
  private readonly inputs: Record<ProfileField, PiInput> = {
    name: new PiInput(),
    flavor: new PiInput(),
    model: new PiInput(),
  };
  private readonly hooks: HarnessSettingsActionHooks;

  /** @param hooks - repaint/apply callbacks owned by the pane */
  constructor(hooks: HarnessSettingsActionHooks,) {
    this.hooks = hooks;
    this.inputs.name.prompt = "name: ";
    this.inputs.flavor.prompt = "flavor: ";
    this.inputs.model.prompt = "good model: ";
  }

  /** @param token - admin session token reused by every action */
  setToken(token: string | undefined,): void {
    this.token = token;
  }

  /** @returns true while a delete or repo-access confirmation is armed */
  isConfirming(): boolean {
    return this.confirm !== null || this.pendingRepoEnable;
  }

  /** @returns true while the add/edit profile form owns the keyboard */
  isFormOpen(): boolean {
    return this.form !== null;
  }

  /** Drop the armed confirmation, open form and repo-access draft (after load/save). */
  reset(): void {
    this.confirm = null;
    this.pendingRepoEnable = false;
    this.repoAccess = null;
    this.closeForm();
  }

  /** Toggle DANGEROUS repo-access draft; enabling requires explicit confirmation. */
  toggleRepoAccess(view: SettingsView | null,): void {
    if (view === null) { return; }
    const next = !(this.repoAccess ?? view.repoAccessEnabled ?? false);
    if (next) {
      this.pendingRepoEnable = true;
      this.hooks.requestRender();
      return;
    }

    this.pendingRepoEnable = false;
    this.repoAccess = next;
  }

  /** @returns the repo-access patch field when the draft differs, else undefined */
  repoAccessPatch(view: SettingsView | null,): boolean | undefined {
    return this.repoAccess !== null && this.repoAccess !== view?.repoAccessEnabled
      ? this.repoAccess
      : undefined;
  }

  /** @returns the displayed repo-access label, `unknown` when the wire omits it */
  repoAccessLabel(view: SettingsView | null,): string {
    const value = this.repoAccess ?? view?.repoAccessEnabled;
    if (value === undefined) { return "unknown"; }
    return value ? "on" : "off";
  }

  /** @returns true when the repo-access draft is unsaved */
  repoAccessDirty(view: SettingsView | null,): boolean {
    return this.repoAccess !== null && this.repoAccess !== view?.repoAccessEnabled;
  }

  /**
   * Route the keys this controller owns.
   * @param data - raw key data
   * @param profile - profile under the pane cursor, when any
   * @returns true when the key was consumed
   */
  handleInput(data: string, profile: SettingsProfile | undefined,): boolean {
    if (this.form !== null) {
      this.handleFormInput(data,);
      return true;
    }

    if (this.confirm !== null) {
      const name = this.confirm;
      this.confirm = null;
      if (data === "y") { void this.deleteProfile(name,); }
      return true;
    }

    if (this.pendingRepoEnable) {
      this.pendingRepoEnable = false;
      if (data === "y") { this.repoAccess = true; }
      this.hooks.requestRender();
      return true;
    }

    if (data === "a") {
      this.openForm("add", undefined,);
      return true;
    }

    if (data === "E") {
      if (profile !== undefined) { this.openForm("edit", profile,); }
      return true;
    }

    if (data === "d") {
      if (profile !== undefined) { this.confirm = profile.name; }
      return true;
    }

    if (data === "t") {
      void this.toggleEnabled(profile,);
      return true;
    }

    if (data === "m") {
      void this.loadMetrics();
      return true;
    }

    return false;
  }

  /** @returns the profile form, confirmations and metrics rows */
  render(width = 60,): string[] {
    const lines: string[] = [];
    if (this.form !== null) { lines.push(...this.renderForm(width,),); }
    if (this.confirm !== null) {
      lines.push(
        `{yellow-fg}Delete profile ${escapeMarkup(this.confirm,)}? y: confirm | n: cancel{/yellow-fg}`,
      );
    }

    if (this.pendingRepoEnable) {
      lines.push(
        "{red-fg}Enable DANGEROUS repo access? y: confirm | n/Esc: cancel (save still required){/red-fg}",
      );
    }

    if (this.metricsError !== null) {
      lines.push(`{red-fg}Metrics unavailable: ${escapeMarkup(this.metricsError,)}{/red-fg}`,);
    } else if (this.metricsLines.length > 0) {
      lines.push(`{bold}Metrics{/bold}`,);
      lines.push(...this.metricsLines.map((line,) => `{gray-fg}${escapeMarkup(line,)}{/gray-fg}`),);
    }

    return lines;
  }

  /** @param width - render width for the inline profile inputs */
  private renderForm(width: number,): string[] {
    const form = this.form;
    if (form === null) { return []; }
    const lines: string[] = [
      form.mode === "add"
        ? "{bold}Add profile{/bold}"
        : `{bold}Edit profile ${escapeMarkup(form.editingName,)}{/bold}`,
    ];

    if (form.mode === "add") { lines.push(...this.inputs.name.render(width,),); }
    else { lines.push(`name: ${escapeMarkup(form.editingName,)}`,); }

    lines.push(...this.inputs.flavor.render(width,), ...this.inputs.model.render(width,),);
    if (form.error !== null) { lines.push(`{red-fg}${escapeMarkup(form.error,)}{/red-fg}`,); }
    lines.push("{gray-fg}Tab: switch field | Enter: save | Esc: cancel{/gray-fg}",);
    return lines;
  }

  /** @param mode - add or edit; @param profile - source row when editing */
  private openForm(mode: "add" | "edit", profile: SettingsProfile | undefined,): void {
    this.form = {
      mode,
      editingName: profile?.name ?? "",
      field: mode === "add" ? "name" : "flavor",
      error: null,
    };

    this.inputs.name.setValue(mode === "add" ? "" : profile?.name ?? "",);
    this.inputs.flavor.setValue(mode === "add" ? "omp" : profile?.flavor ?? "",);
    this.inputs.model.setValue("",);
    this.syncFocus();
    this.hooks.requestRender();
  }

  /** @param data - raw key data while the profile form is open */
  private handleFormInput(data: string,): void {
    const form = this.form;
    if (form === null) { return; }
    if (matchesKey(data, "escape",)) {
      this.closeForm();
      this.hooks.requestRender();
      return;
    }

    if (matchesKey(data, "tab",)) {
      const fields: readonly ProfileField[] = form.mode === "add" ? PROFILE_FIELDS : ["flavor", "model",];
      const index = fields.indexOf(form.field,);
      form.field = fields[(index + 1) % fields.length] ?? fields[0]!;
      this.syncFocus();
      this.hooks.requestRender();
      return;
    }

    if (matchesKey(data, "enter",)) {
      void this.saveForm();
      return;
    }

    this.inputs[form.field].handleInput(data,);
    this.hooks.requestRender();
  }

  /** Point PiInput focus at the form's active field (or none when closed). */
  private syncFocus(): void {
    for (const field of PROFILE_FIELDS) {
      this.inputs[field].focused = this.form?.field === field;
    }
  }

  /** Close the form and clear its typed values. */
  private closeForm(): void {
    this.form = null;
    for (const input of Object.values(this.inputs,)) { input.setValue("",); }
    this.syncFocus();
  }

  /** Save the redacted add/edit form through the shared CRUD routes. */
  private async saveForm(): Promise<void> {
    const form = this.form;
    if (form === null) { return; }
    const editing = form.mode === "edit";
    const name = editing ? form.editingName : this.inputs.name.getValue().trim();
    if (name === "") {
      form.error = "Profile name is required";
      this.hooks.requestRender();
      return;
    }

    const changes: HarnessProfileChanges = {};
    const flavor = this.inputs.flavor.getValue().trim();
    if (flavor !== "") { changes.flavor = flavor; }
    if (!editing) { changes.transport = "acp"; }
    const model = this.inputs.model.getValue().trim();
    if (model !== "") { changes.tiers = { good: { model, capabilities: ["tools",], }, }; }
    const result = editing
      ? await editSettingsProfile(name, changes, this.token,)
      : await addSettingsProfile(name, changes, this.token,);

    if (this.form !== form) { return; }
    if (result.ok) {
      this.closeForm();
      this.hooks.onView(result.data,);
    } else {
      form.error = result.error;
    }

    this.hooks.requestRender();
  }

  /**
   * Delete one DB-only profile after the y-confirm.
   * @param name - profile name
   */
  private async deleteProfile(name: string,): Promise<void> {
    const result = await deleteSettingsProfile(name, this.token,);
    if (result.ok) { this.hooks.onView(result.data,); }
    else { this.hooks.onError(result.error,); }

    this.hooks.requestRender();
  }

  /**
   * Flip the given profile's activation intent through the edit endpoint.
   * @param profile - profile under the cursor, when any
   */
  private async toggleEnabled(profile: SettingsProfile | undefined,): Promise<void> {
    if (profile === undefined) { return; }
    const enabled = profile.enabled === false;
    const result = await editSettingsProfile(profile.name, { enabled, }, this.token,);
    if (result.ok) { this.hooks.onView(result.data,); }
    else { this.hooks.onError(result.error,); }

    this.hooks.requestRender();
  }

  /** Scrape the Prometheus text and keep its first sample lines. */
  private async loadMetrics(): Promise<void> {
    const result = await loadMetricsText(this.token,);
    if (!result.ok) {
      this.metricsLines = [];
      this.metricsError = result.error;
    } else {
      this.metricsError = null;
      this.metricsLines = result.data
        .split("\n",)
        .filter((line,) => line !== "" && !line.startsWith("#",))
        .slice(0, MAX_METRICS,);
    }

    this.hooks.requestRender();
  }
}
