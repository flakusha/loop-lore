// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The inline enqueue prompt's canonical field set and per-field labels,
 * split out of the harness overlay so the view module stays within its
 * size budget. The route owns all validation; these are UI hints only.
 */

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

/** @returns whether the typed effort value is one of the accepted levels */
export function isAcceptedEffort(value: string,): boolean {
  return ENQUEUE_EFFORTS[value] === true;
}
