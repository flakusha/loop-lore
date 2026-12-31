// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Status-bar hint formatting for slash-command and argument completion. */
import type { CommandDescriptor, } from "./api";
import type { ArgCandidate, } from "./commands";

const MAX_MATCHES = 6;

export interface HintState {
  argMatches: ArgCandidate[];
  argIndex: number;
  argCommandName: string | null;
  matches: CommandDescriptor[];
  index: number;
  query: string | null;
  settledCommand: CommandDescriptor | null;
  loading: boolean;
}

/** Format the current completion strip hint, or null when no hint applies. */
export function formatCommandHint(
  state: HintState,
  valveUsage: (descriptor: CommandDescriptor,) => string | null,
): string | null {
  if (state.argMatches.length > 0 && state.argCommandName !== null) {
    const shown = state.argMatches
      .slice(0, MAX_MATCHES,)
      .map((entry, position,) => {
        const text = entry.label ?? entry.value;
        return position === state.argIndex ? `{bold}${text}{/bold}` : text;
      },);

    const overflow = state.argMatches.length > MAX_MATCHES
      ? ` +${state.argMatches.length - MAX_MATCHES} more`
      : "";

    const cursor = state.argIndex >= 0 ? ` [${state.argIndex + 1}/${state.argMatches.length}]` : "";
    return `/${state.argCommandName}  |  ${shown.join("  ",)}${overflow}${cursor}  |  Tab: cycle | Enter: accept`;
  }

  if (state.settledCommand !== null) {
    const usage = valveUsage(state.settledCommand,);
    return usage === null ? null : `{bold}/${state.settledCommand.name}{/bold}  |  ${usage}`;
  }

  if (state.query === null) { return null; }

  if (state.matches.length === 0) {
    return state.loading ? "/ …loading commands" : `/ no command matches "${state.query}"`;
  }

  const shown = state.matches
    .slice(0, MAX_MATCHES,)
    .map((entry, position,) => position === state.index ? `{bold}/${entry.name}{/bold}` : `/${entry.name}`);

  const overflow = state.matches.length > MAX_MATCHES
    ? ` +${state.matches.length - MAX_MATCHES} more`
    : "";

  const cursor = state.index >= 0 ? ` [${state.index + 1}/${state.matches.length}]` : "";

  const single = state.matches.length === 1 ? state.matches[0] : undefined;
  const usage = single === undefined ? null : valveUsage(single,);
  const usagePart = usage === null ? "" : `  |  ${usage}`;

  return `${shown.join("  ",)}${overflow}${cursor}${usagePart}  |  Tab: cycle | Enter: accept`;
}
