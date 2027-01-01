// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Binding descriptors for the transcript copy actions. `TranscriptPane` dispatches on these keys. */

/** One transcript copy binding: the trigger key. */
export interface TranscriptCopyBinding {
  key: string;
}

/** Copy-action bindings handled by `TranscriptPane.handleInput`. */
export const TRANSCRIPT_COPY_BINDINGS = {
  copyMessage: { key: "y", },
  copyTranscript: { key: "Y", },
} as const satisfies Readonly<Record<string, TranscriptCopyBinding>>;

/** Action ids for the transcript copy bindings. */
export type TranscriptCopyAction = keyof typeof TRANSCRIPT_COPY_BINDINGS;

/** Keys that trigger a copy action, mapped to their action id. */
export const TRANSCRIPT_COPY_KEYS: Readonly<Record<string, TranscriptCopyAction>> = Object.fromEntries(
  Object.entries(TRANSCRIPT_COPY_BINDINGS,).map(([action, binding,],) => [binding.key, action,]),
) as Readonly<Record<string, TranscriptCopyAction>>;
