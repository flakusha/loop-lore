// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness admin settings pane: the effective view plus local drafts for the
 * global `enabled`, per-profile `tosGrayzoneAcknowledged` and the DANGEROUS
 * `repoAccessEnabled` switch (saved only through the overlay's confirmed PUT).
 * It also exposes the profile CRUD the backend already serves (enable toggle,
 * confirmed delete) and a read-only metrics scrape. No BYOK fields.
 */
import type { HarnessUseSettingsView, } from "../../frontend/alpine/admin-harness-schema";
import { symbol, } from "../../utils/symbols";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { loadSettings, type SettingsProfile, type SettingsView, } from "./api";
import { formatSettingRow, } from "./display";
import { HarnessSettingsActions, } from "./settings-actions";

/** How many profiles the block shows at once. */
const MAX_VISIBLE = 5;

/** Settings patch draft; `repoAccessEnabled` is present only when changed. */
export interface HarnessSettingsPatchDraft {
  enabled?: boolean;
  acknowledgements?: Record<string, boolean>;
  nonprogrammingAcknowledgements?: Record<string, boolean>;
  repoAccessEnabled?: boolean;
}

/** Safe local settings draft; index wires save key/action. */
export class HarnessSettings {
  private view: SettingsView | null = null;
  private draftEnabled = false;
  private draftAcks: Record<string, boolean> = {};
  private draftUseAcks: Record<string, boolean> = {};
  /** Selected use index inside the current profile's ToS checklist. */
  private useCursor = 0;
  /** Repo-access draft, delete confirmation and metrics scrape. */
  private readonly actions: HarnessSettingsActions;
  /** Last load failure, rendered as a message, never thrown. */
  private error: string | null = null;
  private saveError: string | null = null;
  private savingState = false;
  private saveConfirmPending = false;
  private readonly menu: MenuList;
  private readonly requestRender: () => void;

  /**
   * @param requestRender - repaint hook for async CRUD/metrics reloads
   */
  constructor(requestRender: () => void = () => {
    /* no host wired: tests read render() directly */
  },) {
    this.requestRender = requestRender;
    this.actions = new HarnessSettingsActions({
      requestRender: () => this.requestRender(),
      onView: (view,) => this.markSaved(view,),
      onError: (message,) => {
        this.saveError = message;
      },
    },);

    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: () => {
        /* read-only: Enter does nothing */
      },
      vi: true,
    },);

    this.menu.setHeight(MAX_VISIBLE,);
  }

  /** @returns the loaded settings view, or null when the load failed */
  getView(): SettingsView | null {
    return this.view;
  }

  /** @returns true while the add/edit profile form owns the keyboard */
  isProfileFormOpen(): boolean {
    return this.actions.isFormOpen();
  }

  /**
   * Load the settings view.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    this.actions.setToken(sessionToken,);
    const result = await loadSettings(sessionToken,);
    if (!result.ok) {
      this.view = null;
      this.error = result.error;
      this.menu.resetCursor();
      return;
    }

    this.error = null;
    // A malformed wire body must not leave the row list undefined.
    this.view = {
      ...result.data,
      profiles: Array.isArray(result.data.profiles,) ? result.data.profiles : [],
    };

    this.resetDraft();
    this.menu.resetCursor();
  }

  /**
   * Route pane keys: `r` drafts repo access, `d`/`t` act on the selected
   * profile (delete needs a y-confirm), `m` scrapes metrics, the rest
   * navigates the profile cursor.
   */
  handleInput(data: string,): void {
    if (this.actions.handleInput(data, this.selectedProfile(),)) { return; }

    if (data === "r") {
      this.actions.toggleRepoAccess(this.view,);
      return;
    }

    if (data === "n") {
      this.toggleSelectedNonprogrammingAck();
      return;
    }

    if (data === "[" || data === "]") {
      this.useCursor = Math.max(0, this.useCursor + (data === "]" ? 1 : -1),);
      return;
    }

    this.menu.handleInput(data,);
  }

  /** Flip local draft enabled (saved through the overlay's confirmed PUT). */
  toggleEnabled(): void {
    if (this.view === null) { return; }
    this.draftEnabled = !this.draftEnabled;
  }

  /** Flip selected profile ack in local draft (safe). */
  toggleSelectedAck(): void {
    if (this.view === null) { return; }
    const profile = this.view.profiles[this.menu.getCursor()];
    if (!profile) { return; }
    const current = this.draftAcks[profile.name] ?? profile.tosGrayzoneAcknowledged;
    this.draftAcks[profile.name] = !current;
  }

  /** Flip the selected use-class ack in local draft (`unknown` uses only). */
  toggleSelectedNonprogrammingAck(): void {
    const use = this.selectedUse();
    if (!use || use.verdict !== "unknown") { return; }
    this.draftUseAcks[use.ackKey] = !(this.draftUseAcks[use.ackKey] ?? use.acknowledged);
  }

  /** @returns the checklist row under the use cursor, when there is one */
  private selectedUse(): HarnessUseSettingsView | undefined {
    const uses = this.selectedProfile()?.tosUses ?? [];
    return uses.length === 0 ? undefined : uses[this.useCursor % uses.length];
  }

  /** Build a patch containing only changed fields. */
  buildPatch(): HarnessSettingsPatchDraft {
    if (this.view === null) { return {}; }
    const patch: HarnessSettingsPatchDraft = {};
    if (this.draftEnabled !== this.view.enabled) {
      patch.enabled = this.draftEnabled;
    }

    const repoAccess = this.actions.repoAccessPatch(this.view,);
    if (repoAccess !== undefined) { patch.repoAccessEnabled = repoAccess; }

    const acknowledgements: Record<string, boolean> = {};
    for (const profile of this.view.profiles) {
      const next = this.draftAcks[profile.name] ?? profile.tosGrayzoneAcknowledged;
      if (next !== profile.tosGrayzoneAcknowledged) {
        acknowledgements[profile.name] = next;
      }
    }

    if (Object.keys(acknowledgements,).length > 0) {
      patch.acknowledgements = acknowledgements;
    }

    const nonprogrammingAcknowledgements: Record<string, boolean> = {};
    for (const profile of this.view.profiles) {
      for (const use of profile.tosUses ?? []) {
        const next = this.draftUseAcks[use.ackKey] ?? use.acknowledged;
        if (next !== use.acknowledged) { nonprogrammingAcknowledgements[use.ackKey] = next; }
      }
    }

    if (Object.keys(nonprogrammingAcknowledgements,).length > 0) {
      patch.nonprogrammingAcknowledgements = nonprogrammingAcknowledgements;
    }

    return patch;
  }

  /** @returns true when local draft differs from loaded view */
  hasPendingChanges(): boolean {
    const patch = this.buildPatch();
    return patch.enabled !== undefined || patch.acknowledgements !== undefined ||
      patch.nonprogrammingAcknowledgements !== undefined || patch.repoAccessEnabled !== undefined;
  }

  /** Arm the two-step save confirmation; true when a confirm is now pending. */
  beginSaveConfirm(): boolean {
    if (this.savingState || this.actions.isConfirming() || !this.hasPendingChanges()) { return false; }

    this.saveConfirmPending = true;

    return true;
  }

  /** Cancel a pending save confirmation (draft edits are kept). */
  cancelSaveConfirm(): void {
    this.saveConfirmPending = false;
  }

  /** Subscription-backed profiles whose ack this draft turns ON, named in the save confirmation so the ToS consequence is explicit before PUT. */
  pendingSubscriptionAcks(): string[] {
    if (this.view === null) { return []; }
    return this.view.profiles
      .filter((profile,) =>
        profile.subscriptionBacked &&
        !profile.tosGrayzoneAcknowledged &&
        (this.draftAcks[profile.name] ?? profile.tosGrayzoneAcknowledged)
      )
      .map((profile,) => profile.name);
  }

  /** @returns true while a save confirmation is pending */
  awaitingSaveConfirm(): boolean {
    return this.saveConfirmPending;
  }

  /** Apply saved server view and clear draft/save state. */
  markSaved(view: SettingsView,): void {
    this.view = {
      ...view,
      profiles: Array.isArray(view.profiles,) ? view.profiles : [],
    };

    this.error = null;
    this.saveError = null;
    this.savingState = false;
    this.resetDraft();
  }

  /** @param v - whether a save request is in flight */
  setSaving(v: boolean,): void {
    this.savingState = v;
  }

  /** @returns true while saving */
  saving(): boolean {
    return this.savingState;
  }

  /** @param msg - save error to show, or null to clear */
  setSaveError(msg: string | null,): void {
    this.saveError = msg;
  }

  private resetDraft(): void {
    this.saveConfirmPending = false;
    this.actions.reset();
    this.draftEnabled = this.view?.enabled ?? false;
    this.draftAcks = {};
    this.draftUseAcks = {};
    this.useCursor = 0;
    for (const profile of this.view?.profiles ?? []) {
      this.draftAcks[profile.name] = profile.tosGrayzoneAcknowledged;
    }
  }

  /** @returns the profile under the cursor, when there is one */
  private selectedProfile(): SettingsProfile | undefined {
    return this.view?.profiles[this.menu.getCursor()];
  }

  /**
   * The load error, when there is no view to show it beside.
   * @returns the message, or null when the view loaded fine
   */
  loadError(): string | null {
    return this.view === null ? this.error : null;
  }

  /**
   * Render the settings block: header, effective state and profile rows.
   * @param width - inner width of the overlay frame
   * @param focused - true when the Up/Down cursor is on this list
   * @returns the block rows, empty while no view is loaded
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.view === null) { return []; }

    const marker = focused ? " ←" : "";
    const dirty = this.hasPendingChanges() ? " {yellow-fg}[unsaved]{/yellow-fg}" : "";
    const repoDirty = this.actions.repoAccessDirty(this.view,) ? " {yellow-fg}[unsaved]{/yellow-fg}" : "";

    const enabled = this.draftEnabled
      ? `${symbol("checkboxOn",)} enabled: on`
      : `${symbol("checkboxOff",)} enabled: off`;

    const lines: string[] = [
      `{bold}Harness settings${marker}{/bold}${dirty}`,
      `${enabled}  repo access: ${this.actions.repoAccessLabel(this.view,)}${repoDirty}`,
      ...this.menu.render(width,),
      ...this.actions.render(width,),
    ];

    if (this.savingState) {
      lines.push(`{gray-fg}Saving...{/gray-fg}`,);
    }

    if (this.saveError !== null) {
      lines.push(`{red-fg}Save failed: ${escapeMarkup(this.saveError,)}{/red-fg}`,);
    }

    const ackNames = this.saveConfirmPending ? this.pendingSubscriptionAcks() : [];
    const repoNote = this.saveConfirmPending && this.buildPatch().repoAccessEnabled !== undefined
      ? " Repo access will change."
      : "";

    const hint = this.saveConfirmPending
      ? ackNames.length > 0
        ? `Acknowledge ToS for ${
          ackNames.map((name,) => escapeMarkup(name,)).join(", ",)
        }? y: confirm | n: cancel${repoNote}`
        : `Save settings? y: confirm | n: cancel${repoNote}`
      : focused
      ? "[e] enable [r] repo access [space] ack [n] ack use [[]/[]] use [a] add [E] edit [d] delete [t] profile on/off [m] metrics [s] save [Tab] switch"
      : "[Tab] switch list";

    lines.push(`{gray-fg}${hint}{/gray-fg}`,);

    return lines;
  }

  private rows(): string[] {
    return (this.view?.profiles ?? []).map((profile,) => {
      const row = formatSettingRow(profile, this.draftAcks[profile.name] ?? profile.tosGrayzoneAcknowledged,);
      const uses = profile.tosUses ?? [];
      if (uses.length === 0) { return row; }
      const cursor = this.useCursor % uses.length;
      const checklist = uses.map((use, index,) => {
        const acked = this.draftUseAcks[use.ackKey] ?? use.acknowledged;
        return `${index === cursor ? symbol("cursor",) : ""}${use.use}${
          acked ? symbol("checkboxOn",) : symbol("checkboxOff",)
        }`;
      },).join(" ",);

      return `${row}  ${checklist}`;
    },);
  }
}
