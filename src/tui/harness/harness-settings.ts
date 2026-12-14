// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness admin settings pane: read-only view plus SAFE local toggles for
 * global `enabled` and per-profile `tosGrayzoneAcknowledged`. Save is wired by
 * the overlay; this pane never sends repoAccessEnabled or profile CRUD/BYOK.
 */
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { loadSettings, type SettingsProfile, type SettingsView, } from "./api";

/** How many profiles the block shows at once. */
const MAX_VISIBLE = 5;

/** Safe settings patch shape (no repoAccessEnabled). */
export interface HarnessSettingsPatchDraft {
  enabled?: boolean;
  acknowledgements?: Record<string, boolean>;
}

/**
 * Format one configured profile row: name, flavor, acknowledgement and the
 * availability verdict the server probed.
 * @param profile - one profile from the settings view
 * @param acked - local draft acknowledgement state
 * @returns blessed markup for the settings block
 */
export function formatSettingRow(profile: SettingsProfile, acked = profile.tosGrayzoneAcknowledged,): string {
  const status = profile.availability;
  const availability = status.available
    ? status.version === null || status.version === undefined
      ? "available"
      : `available ${escapeMarkup(status.version,)}`
    : `unavailable ${escapeMarkup(status.reason ?? "",)}`;

  const acknowledgement = acked ? "[x] ack (acknowledged)" : "[ ] ack (unacknowledged)";

  return `{cyan-fg}${escapeMarkup(profile.name,)}{/cyan-fg}  ${
    escapeMarkup(profile.flavor,)
  }  ${acknowledgement}  ${availability}`;
}

/** Safe local settings draft; index wires save key/action. */
export class HarnessSettings {
  private view: SettingsView | null = null;
  private draftEnabled = false;
  private draftAcks: Record<string, boolean> = {};
  /** Last load failure, rendered as a message, never thrown. */
  private error: string | null = null;
  private saveError: string | null = null;
  private savingState = false;
  private saveConfirmPending = false;
  private readonly menu: MenuList;

  constructor() {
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

  /**
   * Load the settings view.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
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

  /** Route navigation keys to the profile cursor; no key mutates settings. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /** Flip local draft enabled (safe; no repoAccessEnabled). */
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

  /** Build a safe patch containing only changed fields (never repoAccessEnabled). */
  buildPatch(): HarnessSettingsPatchDraft {
    if (this.view === null) { return {}; }
    const patch: HarnessSettingsPatchDraft = {};
    if (this.draftEnabled !== this.view.enabled) {
      patch.enabled = this.draftEnabled;
    }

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

    return patch;
  }

  /** @returns true when local draft differs from loaded view */
  hasPendingChanges(): boolean {
    const patch = this.buildPatch();
    return patch.enabled !== undefined || patch.acknowledgements !== undefined;
  }

  /** Arm the two-step save confirmation; true when a confirm is now pending. */
  beginSaveConfirm(): boolean {
    if (this.savingState || !this.hasPendingChanges()) { return false; }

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
    this.draftEnabled = this.view?.enabled ?? false;
    this.draftAcks = {};
    for (const profile of this.view?.profiles ?? []) {
      this.draftAcks[profile.name] = profile.tosGrayzoneAcknowledged;
    }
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
    const repoAccess = this.view.repoAccessEnabled === undefined
      ? "unknown"
      : this.view.repoAccessEnabled
      ? "on"
      : "off";

    const enabled = this.draftEnabled ? "[x] enabled: on" : "[ ] enabled: off";

    const lines: string[] = [
      `{bold}Harness settings${marker}{/bold}${dirty}`,
      `${enabled}  repo access: ${repoAccess} (read-only)`,
      ...this.menu.render(width,),
    ];

    if (this.savingState) {
      lines.push(`{gray-fg}Saving...{/gray-fg}`,);
    }

    if (this.saveError !== null) {
      lines.push(`{red-fg}Save failed: ${escapeMarkup(this.saveError,)}{/red-fg}`,);
    }

    const ackNames = this.saveConfirmPending ? this.pendingSubscriptionAcks() : [];
    const hint = this.saveConfirmPending
      ? ackNames.length > 0
        ? `Acknowledge ToS for ${ackNames.map((name,) => escapeMarkup(name,)).join(", ",)}? y: confirm | n: cancel`
        : "Save settings? y: confirm | n: cancel"
      : focused
      ? "[e] toggle enabled  [space] toggle ack  [s] save  [Tab] switch list"
      : "[Tab] switch list";

    lines.push(`{gray-fg}${hint}{/gray-fg}`,);

    return lines;
  }

  private rows(): string[] {
    return (this.view?.profiles ?? []).map((profile,) =>
      formatSettingRow(profile, this.draftAcks[profile.name] ?? profile.tosGrayzoneAcknowledged,)
    );
  }
}
