// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Keyphrase-triggered journal recall (TASK-KEYPHRASE-RECALL).
 *
 * Journal entries are actor memories whose `keywords` JSON array holds
 * trigger phrases (Kindroid-style, up to 8 per entry). This module is the
 * pure matching + per-chat cooldown half; the prompt-assembly hook lives in
 * `assistant/prompt/sections/memories-keyphrase.ts`.
 *
 * Matching is a case-insensitive substring test — reliable recall beats
 * precision here (the ticket's own guidance: use unique, non-generic
 * keyphrases). Cooldown state is a process-local cache over the durable
 * memory audit log: one injection per (chat, memory) within the TTL, so a
 * repeated mention cannot flood the prompt with the same entry on every
 * turn. The ledger is seeded from audit rows at assembly time, so a restart
 * does not reset it.
 */

/** Max keyphrase-triggered recalls injected for one message (ticket default). */
export const DEFAULT_MAX_KEYPHRASE_RECALLS = 3;

/** Cooldown before the same entry may be keyphrase-recalled again in a chat. */
export const DEFAULT_KEYPHRASE_COOLDOWN_MS = 15 * 60 * 1000;

/** A journal entry candidate: id + its trigger phrases. */
export interface KeyphraseCandidate {
  id: string;
  keywords: string[];
}

/** Options for {@link findKeyphraseMatches}. */
export interface FindKeyphraseMatchesOpts {
  /** Message text to scan (lower-cased once inside the scan). */
  text: string;
  entries: readonly KeyphraseCandidate[];
  /** Cap on matches for this message. Defaults to 3; <= 0 returns []. */
  maxMatches?: number;
}

/** Options for the per-(chat, memory) cooldown helpers. */
export interface KeyphraseCooldownOpts {
  chatId: string;
  memoryId: string;
  /** Injectable clock (ms since epoch). Defaults to Date.now(). */
  now?: number;
  ttlMs?: number;
}

/** Cooldown ledger: `chatId\u0000memoryId` → last injection time (ms). */
const cooldowns = new Map<string, number>();

/**
 * Ledger size at which a sweep for expired pairs runs. Not a hard cap —
 * steady-state size is the number of pairs inside the TTL.
 */
const MAX_COOLDOWN_ENTRIES = 5_000;

/**
 * @param opts
 * @returns map key for a (chat, memory) pair
 */
function cooldownKey(opts: KeyphraseCooldownOpts,): string {
  return `${opts.chatId}\u0000${opts.memoryId}`;
}

/**
 * Needle-only match against text already lower-cased by the caller.
 * @param lowerText
 * @param phrase
 */
function containsKeyphrase(lowerText: string, phrase: string,): boolean {
  const needle = phrase.trim().toLowerCase();
  return needle !== "" && lowerText.includes(needle,);
}

/**
 * Case-insensitive substring match of one keyphrase in the message text.
 * @param text - raw message text (any case)
 * @param phrase - the keyphrase (trimmed; empty never matches)
 * @returns whether the keyphrase appears in the text
 */
export function matchesKeyphrase(text: string, phrase: string,): boolean {
  return containsKeyphrase(text.toLowerCase(), phrase,);
}

/**
 * Scan entries for keyphrase hits against one message, capped at
 * `maxMatches` (per-message recall limit, ticket default 3).
 * @param opts
 * @returns matching entries in input order
 */
export function findKeyphraseMatches(opts: FindKeyphraseMatchesOpts,): KeyphraseCandidate[] {
  const max = opts.maxMatches ?? DEFAULT_MAX_KEYPHRASE_RECALLS;
  if (max <= 0) { return []; }
  const out: KeyphraseCandidate[] = [];
  const lowerText = opts.text.toLowerCase();
  for (const entry of opts.entries) {
    if (out.length >= max) { break; }
    if (entry.keywords.some((kw,) => containsKeyphrase(lowerText, kw,))) {
      out.push(entry,);
    }
  }

  return out;
}

/**
 * @param opts
 * @returns true when this (chat, memory) pair is outside its cooldown window
 */
export function keyphraseRecallAllowed(opts: KeyphraseCooldownOpts,): boolean {
  const last = cooldowns.get(cooldownKey(opts,),);
  if (last === undefined) { return true; }
  const now = opts.now ?? Date.now();
  return now - last >= (opts.ttlMs ?? DEFAULT_KEYPHRASE_COOLDOWN_MS);
}

/**
 * Start the cooldown window for a (chat, memory) pair. Expired pairs are swept
 * once the ledger reaches `MAX_COOLDOWN_ENTRIES`, so the steady-state size is
 * the number of pairs inside the TTL, not the total ever seen.
 * @param opts
 */
export function recordKeyphraseRecall(opts: KeyphraseCooldownOpts,): void {
  if (cooldowns.size >= MAX_COOLDOWN_ENTRIES) {
    const now = opts.now ?? Date.now();
    const ttl = opts.ttlMs ?? DEFAULT_KEYPHRASE_COOLDOWN_MS;
    for (const [key, at,] of cooldowns) {
      if (now - at >= ttl) { cooldowns.delete(key,); }
    }
  }

  cooldowns.set(cooldownKey(opts,), opts.now ?? Date.now(),);
}

/**
 * Seed the cooldown ledger from persisted history (the audit log is the
 * durable store; this Map is only a per-process cache). The newest timestamp
 * wins, so seeding never shortens an existing cooldown.
 * @param entries - one entry per (chat, memory) with its last injection time
 */
export function seedKeyphraseRecallCooldowns(
  entries: Iterable<{ chatId: string; memoryId: string; at: number }>,
): void {
  for (const entry of entries) {
    const key = cooldownKey(entry,);
    const previous = cooldowns.get(key,);
    if (previous === undefined || entry.at > previous) { cooldowns.set(key, entry.at,); }
  }
}

/** Clear all cooldown state (tests; also safe on config reload). */
export function clearKeyphraseRecallCooldowns(): void {
  cooldowns.clear();
}
