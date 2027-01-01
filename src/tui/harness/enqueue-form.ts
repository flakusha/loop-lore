// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The inline enqueue prompt's canonical field set and per-field labels,
 * split out of the harness overlay so the view module stays within its
 * size budget. The route owns all validation; these are UI hints only.
 */
import { escapeMarkup, } from "../markup";

/** Required fields first, then optional fields (empty = omitted). */
export const ENQUEUE_FIELDS = [
  "profile",
  "chatId",
  "actorId",
  "prompt",
  "model",
  "effort",
  "priority",
  "worktreeRef",
  "turnKey",
  "deadline",
  "batchId",
] as const;

export type EnqueueField = typeof ENQUEUE_FIELDS[number];

const ENQUEUE_REQUIRED: Record<EnqueueField, boolean> = {
  profile: true,
  chatId: true,
  actorId: true,
  prompt: true,
  model: false,
  effort: false,
  priority: false,
  worktreeRef: false,
  turnKey: false,
  deadline: false,
  batchId: false,
};

const ENQUEUE_EFFORTS: Record<string, true> = { low: true, medium: true, high: true, };

export function enqueuePromptLabel(field: EnqueueField,): string {
  const hint = ENQUEUE_REQUIRED[field]
    ? "required"
    : field === "effort"
    ? "optional: low|medium|high"
    : field === "priority"
    ? "optional: integer"
    : field === "deadline"
    ? "optional: ISO date-time"
    : "optional";

  return `${field} (${hint}): `;
}

export function emptyEnqueueDraft(): Record<EnqueueField, string> {
  return {
    profile: "",
    chatId: "",
    actorId: "",
    prompt: "",
    model: "",
    effort: "",
    priority: "",
    worktreeRef: "",
    turnKey: "",
    deadline: "",
    batchId: "",
  };
}

/** One profile suggestion for the enqueue picker (name offered, flavor shown). */
export interface ProfileOption {
  name: string;
  flavor: string;
}

/**
 * Sort settings profiles flavor-first, then name (model-browser pattern).
 * @param profiles - profiles from the loaded settings view
 * @returns sorted suggestions
 */
export function sortedProfileOptions(profiles: readonly ProfileOption[],): ProfileOption[] {
  return profiles
    .map((p,) => ({ name: p.name, flavor: p.flavor, }))
    .sort((a, b,) => a.flavor.localeCompare(b.flavor,) || a.name.localeCompare(b.name,));
}

/**
 * Numbered picker lines shown while the profile field is collected.
 * @param options - sorted suggestions
 * @returns one blessed-markup-safe line per option, empty when none
 */
export function formatProfilePickerLines(options: readonly ProfileOption[],): string[] {
  return options.map((option, index,) =>
    `  ${index + 1}. ${escapeMarkup(option.name,)} (${escapeMarkup(option.flavor,)})`
  );
}

/**
 * Resolve a typed profile value: a bare in-range number picks that option,
 * anything else stays free text (the route validates either way).
 * @param value - the typed profile field
 * @param options - sorted suggestions
 * @returns the picked profile name, or the value unchanged
 */
export function resolveProfilePick(value: string, options: readonly ProfileOption[],): string {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed,)) { return value; }
  const picked = options[Number(trimmed,) - 1];
  return picked?.name ?? value;
}

/** @returns whether the typed effort value is one of the accepted levels */
export function isAcceptedEffort(value: string,): boolean {
  return ENQUEUE_EFFORTS[value] === true;
}
