// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { escapeMarkup, } from "../markup";
import type { SettingsProfile, } from "./api";
import type { HarnessProfileUsage, HarnessSettingsView, } from "./types";

/**
 * Format the unified usage view (the same rows the admin panel reads).
 * @param rows - per-profile usage and remaining budget
 * @returns blessed markup lines for the TUI panel
 */
export function formatUsage(rows: HarnessProfileUsage[] | undefined,): string {
  if (!Array.isArray(rows,) || rows.length === 0) { return "{gray-fg}Usage: no profiles{/gray-fg}"; }

  return [
    "{bold}Usage{/bold}",
    ...rows.map((row,) => {
      const tokens = row.remainingTokensInDay === null
        ? "unlimited"
        : `${row.remainingTokensInDay}/${row.tokensPerDayCap ?? "—"} tokens left`;

      const rpm = row.remainingDispatches === null
        ? "unlimited"
        : `${row.remainingDispatches}/${row.rpmCap ?? "—"} rpm left`;

      return `${escapeMarkup(row.profile,)}  ${tokens}  ${rpm}  breaker ${row.breakerOpen ? "open" : "closed"}`;
    },),
  ].join("\n",);
}

/**
 * Format the master-switch line of the harness settings view.
 * @param settings - the decoded settings response
 * @returns one blessed markup line
 */
export function formatSettingsSummary(settings: HarnessSettingsView,): string {
  const repo = settings.repoAccessEnabled === undefined ? "—" : settings.repoAccessEnabled ? "on" : "off";
  return `{bold}Harness settings{/bold}  enabled ${settings.enabled ? "on" : "off"}  repoAccess ${repo}`;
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

export function formatSettingsProfile(profile: HarnessSettingsView["profiles"][number],): string {
  const ack = profile.tosGrayzoneAcknowledged ? "{green-fg}ack{/green-fg}" : "{red-fg}pending{/red-fg}";
  return `${escapeMarkup(profile.name,)}  ${escapeMarkup(profile.flavor,)}  ToS ${ack}  ${
    escapeMarkup(profile.noteKey,)
  }`;
}
