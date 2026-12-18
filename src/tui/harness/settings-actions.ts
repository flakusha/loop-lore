// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * CRUD, repo-access drafting and metrics scraping for the harness settings
 * pane, split out so the pane stays inside the file-size budget. Every write
 * goes through the admin token and repaints through the injected hooks.
 */
import { escapeMarkup, } from "../markup";
import {
  deleteSettingsProfile,
  editSettingsProfile,
  loadMetricsText,
  type SettingsProfile,
  type SettingsView,
} from "./api";

/** How many metrics sample lines the pane shows. */
const MAX_METRICS = 5;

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
  /** Repo-access draft; null means untouched since the last reset. */
  private repoAccess: boolean | null = null;
  /** Sample lines from the last metrics scrape (comments skipped). */
  private metricsLines: string[] = [];
  private metricsError: string | null = null;
  private readonly hooks: HarnessSettingsActionHooks;

  /** @param hooks - repaint/apply callbacks owned by the pane */
  constructor(hooks: HarnessSettingsActionHooks,) {
    this.hooks = hooks;
  }

  /** @param token - admin session token reused by every action */
  setToken(token: string | undefined,): void {
    this.token = token;
  }

  /** @returns true while a delete confirmation is armed */
  isConfirming(): boolean {
    return this.confirm !== null;
  }

  /** Drop the armed confirmation and the repo-access draft (after load/save). */
  reset(): void {
    this.confirm = null;
    this.repoAccess = null;
  }

  /** Flip the DANGEROUS repo-access draft; nothing is written until a save. */
  toggleRepoAccess(view: SettingsView | null,): void {
    if (view === null) { return; }
    this.repoAccess = !(this.repoAccess ?? view.repoAccessEnabled ?? false);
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
    if (this.confirm !== null) {
      const name = this.confirm;
      this.confirm = null;
      if (data === "y") { void this.deleteProfile(name,); }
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

  /** @returns the delete confirmation and metrics rows */
  render(): string[] {
    const lines: string[] = [];
    if (this.confirm !== null) {
      lines.push(
        `{yellow-fg}Delete profile ${escapeMarkup(this.confirm,)}? y: confirm | n: cancel{/yellow-fg}`,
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
