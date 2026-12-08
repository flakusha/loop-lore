// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only harness admin settings for the overlay: the effective view the
 * server returns, including per-profile binary availability. The HTTP call
 * lives in ./api; this pane only lists and navigates — it has no write keys.
 */
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { loadSettings, type SettingsProfile, type SettingsView, } from "./api";

/** How many profiles the block shows at once. */
const MAX_VISIBLE = 5;

/**
 * Format one configured profile row: name, flavor, acknowledgement and the
 * availability verdict the server probed.
 * @param profile - one profile from the settings view
 * @returns blessed markup for the settings block
 */
export function formatSettingRow(profile: SettingsProfile,): string {
  const status = profile.availability;
  const availability = status.available
    ? status.version === null || status.version === undefined
      ? "available"
      : `available ${escapeMarkup(status.version,)}`
    : `unavailable ${escapeMarkup(status.reason ?? "",)}`;

  const acknowledgement = profile.tosGrayzoneAcknowledged
    ? "acknowledged"
    : "unacknowledged";

  return `{cyan-fg}${escapeMarkup(profile.name,)}{/cyan-fg}  ${
    escapeMarkup(profile.flavor,)
  }  ${acknowledgement}  ${availability}`;
}

/** Observation only: no PUT, no toggles, no profile or acknowledgement writes. */
export class HarnessSettings {
  private view: SettingsView | null = null;
  /** Last load failure, rendered as a message, never thrown. */
  private error: string | null = null;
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

    this.menu.resetCursor();
  }

  /** Route navigation keys to the profile cursor; no key mutates settings. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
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
    const repoAccess = this.view.repoAccessEnabled === undefined
      ? "unknown"
      : this.view.repoAccessEnabled
      ? "on"
      : "off";

    const lines: string[] = [
      `{bold}Harness settings${marker}{/bold}`,
      `enabled: ${this.view.enabled ? "on" : "off"}  repo access: ${repoAccess}`,
      ...this.menu.render(width,),
    ];

    lines.push(`{gray-fg}[Tab] switch list{/gray-fg}`,);

    return lines;
  }

  private rows(): string[] {
    return (this.view?.profiles ?? []).map((profile,) => formatSettingRow(profile,));
  }
}
