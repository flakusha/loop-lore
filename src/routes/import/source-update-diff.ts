// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/routes/import/source-update-diff.ts
//
// Pure helpers for the imported-character update check: the text
// fields compared/applied, the local-vs-remote diff, the validated
// apply-field update record, and legacy settings provenance parsing.
// Extracted verbatim from source-update.ts; the route delegates here.

import type { CanonicalCharacter, } from "../../characters/spec";
import { jsonParseOr, } from "../../utils";

/** Text fields compared/applied: public (card) name -> canonical key + actor column. */
interface TextFieldMapping {
  field: string;
  canonical: keyof CanonicalCharacter;
  column: string;
}

const TEXT_FIELDS: readonly TextFieldMapping[] = [
  { field: "name", canonical: "name", column: "display_name", },
  { field: "description", canonical: "description", column: "description", },
  { field: "personality", canonical: "personality", column: "personality", },
  { field: "appearance", canonical: "appearance", column: "appearance", },
  { field: "scenario", canonical: "scenario", column: "scenario", },
  { field: "first_mes", canonical: "welcome_message", column: "welcome_message", },
  { field: "mes_example", canonical: "mes_example", column: "mes_example", },
  { field: "system_prompt", canonical: "system_prompt", column: "system_prompt", },
  { field: "post_history_instructions", canonical: "post_history_instructions", column: "post_history_instructions", },
  { field: "creator_notes", canonical: "creator_notes", column: "creator_notes", },
];

/** Accepted apply-field aliases: `welcome_message` is the canonical key for `first_mes`. */
const FIELD_ALIASES: Record<string, string> = { welcome_message: "first_mes", };

const VALUE_LIMIT = 200;

/** Normalise a possibly-null text value for comparison. */
function norm(value: unknown,): string {
  return typeof value === "string" ? value : value == null ? "" : String(value,);
}

/** Truncate a diff value for the UI. */
function short(value: string,): string {
  return value.length > VALUE_LIMIT ? value.slice(0, VALUE_LIMIT,) : value;
}

interface TextFieldDiff {
  field: string;
  localValue: string;
  remoteValue: string;
}

/** Differing text fields between the local actor row and the remote card. */
export function computeTextDiff(
  local: Record<string, unknown>,
  remote: CanonicalCharacter,
): TextFieldDiff[] {
  return TEXT_FIELDS.flatMap((entry,) => {
    const localValue = norm(local[entry.column],);
    const remoteValue = norm(remote[entry.canonical],);
    return localValue === remoteValue
      ? []
      : [{
        field: entry.field,
        localValue: short(localValue,),
        remoteValue: short(remoteValue,),
      },];
  },);
}

/**
 * Validate submitted apply fields against the supported text fields.
 * @returns the alias-normalised fields, or null when empty/unknown.
 */
export function normalizeApplyFields(submitted: string[],): string[] | null {
  const normalized = submitted.map((f,) => FIELD_ALIASES[f] ?? f);
  const known = new Set(TEXT_FIELDS.map((e,) => e.field),);
  if (submitted.length === 0 || normalized.some((f,) => !known.has(f,))) { return null; }

  return normalized;
}

/** Build the actor-column update record for the selected fields from the remote card. */
export function buildApplyUpdate(
  normalized: readonly string[],
  remote: CanonicalCharacter,
): Record<string, unknown> {
  const update: Record<string, unknown> = {};
  for (const field of new Set(normalized,)) {
    const entry = TEXT_FIELDS.find((e,) => e.field === field)!;
    const value = remote[entry.canonical];
    update[entry.column] = typeof value === "string" ? value : value == null ? null : String(value,);
  }

  return update;
}

/** Update status from the local and remote `character_version` values. */
export function sourceUpdateStatus(
  localVersion: string | null,
  remoteVersion: string | null,
): "current" | "update_available" | "unknown" {
  return localVersion && remoteVersion
    ? (localVersion === remoteVersion ? "current" : "update_available")
    : "unknown";
}

/** Provenance recorded in `settings.source` by older imports (pre-columns). */
export function settingsSource(settings: string,): { host?: string; remoteId?: string; url?: string } {
  const parsed = jsonParseOr<unknown>(settings ?? "{}", null,);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed,)) { return {}; }
  const stored = (parsed as Record<string, unknown>).source;
  if (!stored || typeof stored !== "object" || Array.isArray(stored,)) { return {}; }
  const s = stored as Record<string, unknown>;
  return {
    host: typeof s.host === "string" ? s.host : undefined,
    remoteId: typeof s.remoteId === "string" ? s.remoteId : undefined,
    url: typeof s.url === "string" ? s.url : undefined,
  };
}
