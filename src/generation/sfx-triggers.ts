// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * SFX cue detection over message text (epic-ambient-music-sfx phase 3).
 *
 * Only marked actions (`*door creaks open*`) become cues: unmarked prose
 * mentions a sword often without any sound happening, so plain keywords are
 * deliberately ignored. The returned cue list is provider-independent; the
 * caller resolves each sound from the library or generation.
 */

/** One detected SFX cue. */
export interface SfxCue {
  /** Library sound id, e.g. "door". */
  sound: string;
  /** The matched marker text, verbatim. */
  text: string;
  /** Offset of the marker in the source text. */
  index: number;
}

/** Asterisk action marker: `*door creaks open*` (no nesting, bounded length). */
const ASTERISK_ACTION = /\*([^*\n]{2,80})\*/g;

/**
 * Library sound keywords: the first keyword found in the action phrase wins.
 * Ordered longest-first so "footsteps" beats "step".
 */
const SOUND_KEYWORDS: ReadonlyArray<readonly [string, string,]> = [
  ["footsteps", "footstep",],
  ["footstep", "footstep",],
  ["sword", "sword",],
  ["blade", "sword",],
  ["slash", "sword",],
  ["spell", "spell",],
  ["magic", "spell",],
  ["cast", "spell",],
  ["door", "door",],
  ["creak", "door",],
  ["knock", "knock",],
  ["thunder", "thunder",],
  ["rain", "rain",],
  ["explosion", "explosion",],
  ["fire", "fire",],
  ["wind", "wind",],
];

/**
 * Map an action phrase to a library sound.
 * @param phrase - lower-cased marker content
 * @returns the sound id, or undefined when nothing matches
 */
function resolveSound(phrase: string,): string | undefined {
  for (const [keyword, sound,] of SOUND_KEYWORDS) {
    if (phrase.includes(keyword,)) { return sound; }
  }

  return undefined;
}

/**
 * Detect SFX cues in one message.
 * @param text - message content
 * @returns one cue per recognised `*action*` marker, in text order
 */
export function detectSfxCues(text: string,): SfxCue[] {
  const cues: SfxCue[] = [];
  for (const match of text.matchAll(ASTERISK_ACTION,)) {
    const phrase = match[1]!.trim().toLowerCase();
    const sound = resolveSound(phrase,);
    if (sound) { cues.push({ sound, text: match[0]!, index: match.index ?? 0, },); }
  }

  return cues;
}
