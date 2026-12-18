// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * lore-prefilter - FTS5 candidate narrowing for lorebook activation.
 *
 * The lore injector matches each entry's `keys` / `key_groups` against the
 * conversation scan window (see `lore-activation.ts`). That check is the final
 * authority; this module only rules out entries whose plain-key activation can
 * never fire, using the `lore_fts` index (migration 049) in one MATCH query.
 *
 * Safety invariant: the prefilter NEVER drops an entry the activation gate
 * could inject. Entries whose activation does not depend on plain keyword
 * matching (constant / non-selective, regex keys, no parsed keys) are always
 * candidates, and any FTS failure falls back to the full scan.
 */
import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import type { DB, } from "../../../db/schema";
import { parseKeyGroups, parseKeywords, } from "../keywords";
import type { LoreRow, } from "./lore-types";

/** The entry fields the prefilter classifies on. */
export type PrefilterEntry = Pick<LoreRow, "id" | "keys" | "key_type" | "key_groups" | "constant" | "selective">;

/**
 * Build a safe FTS5 MATCH expression: every window word as a quoted OR term.
 * Quoting keeps FTS operators (`OR`, `NEAR`, `*`, …) inert; the words come from
 * the same lowercase `[a-z0-9]+` split the activation matcher uses.
 * @param words - Lowercased scan-window words
 * @returns The MATCH expression, or null when there is nothing to match
 */
export function buildLoreFtsQuery(words: Iterable<string>,): string | null {
  const terms: string[] = [];
  for (const word of words) {
    if (word.length > 0) { terms.push(`"${word.replaceAll('"', '""',)}"`,); }
  }

  return terms.length > 0 ? terms.join(" OR ",) : null;
}

/**
 * Whether FTS can rule this entry out. It cannot when activation bypasses
 * plain keyword matching:
 * - constant / non-selective entries inject without keys;
 * - regex keys match arbitrary text, which FTS cannot evaluate;
 * - an entry with no parsed keys injects unconditionally ("no-keys").
 * Key-group entries are filterable: group keys are matched as whole words,
 * exactly what the indexed key text supports.
 * @param entry - Lore row subset
 * @returns true when a plain-key match is required for activation
 */
export function isFtsFilterable(entry: PrefilterEntry,): boolean {
  if (!entry.selective || entry.constant) { return false; }
  if (entry.key_type === "regex") { return false; }
  if (parseKeyGroups(entry.key_groups,)) { return true; }
  return parseKeywords(entry.keys,).length > 0;
}

/**
 * Narrow lore entries to the FTS candidates for one scan window.
 *
 * Returns the ids of entries that may proceed to the activation gate: every
 * non-filterable entry, plus filterable entries whose key text shares at least
 * one token with the window. The window must be a superset of every entry's
 * own (scan-depth-sliced) window, so a per-entry match is never missed.
 * @param db - typed Kysely instance (needs `lore_fts`; a missing index or a
 *   rejected MATCH expression falls back to admitting everything)
 * @param entries - Enabled lore rows loaded for this turn
 * @param words - Lowercased words of the full scan window
 * @returns Ids admitted to the activation gate
 */
export async function prefilterLoreEntries(
  db: Kysely<DB>,
  entries: readonly PrefilterEntry[],
  words: Iterable<string>,
): Promise<Set<string>> {
  const candidates = new Set<string>();
  const filterable: PrefilterEntry[] = [];
  for (const entry of entries) {
    if (isFtsFilterable(entry,)) { filterable.push(entry,); }
    else { candidates.add(entry.id,); }
  }

  const query = buildLoreFtsQuery(words,);
  if (query === null || filterable.length === 0) {
    for (const entry of filterable) { candidates.add(entry.id,); }
    return candidates;
  }

  try {
    const rows = await sql<{ entry_id: string }>`
      SELECT entry_id FROM lore_fts WHERE lore_fts MATCH ${query}
    `.execute(db,);

    const matched = new Set<string>();
    for (const row of rows.rows) { matched.add(row.entry_id,); }
    for (const entry of filterable) {
      if (matched.has(entry.id,)) { candidates.add(entry.id,); }
    }
  } catch {
    // Missing index (partial test schema / pre-049 DB) or an FTS-rejected
    // expression: never narrow on failure - the activation gate stays final.
    for (const entry of filterable) { candidates.add(entry.id,); }
  }

  return candidates;
}
