// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Stored plugin config access (FEAT-051).
 *
 * Owns the `plugin_state.config_json` read/write pair so the loader and the
 * admin config routes share one storage boundary. Both are scoped by
 * (name, origin): a row earned by one origin is invisible to another. Reads
 * are best-effort: a missing row, a DB error, or malformed JSON all fall back
 * to `{}` so a bad row can never block plugin load.
 */

import type { Kysely, } from "kysely";
import { PluginStatus, } from "../../../../src/db/enums";
import type { DB, } from "../../../../src/db/schema";
import { getLogger, } from "../../../../src/logger";
import type { CredentialKeySource, } from "../../../../src/integrations/secrets";
import { REDACTED_MARKER, resolveCredential, sealCredential, SECRET_REF_PREFIX, } from "../../../../src/integrations/secrets";
import { jsonStringifyOr, } from "../../../../src/utils";
import { parseStoredPluginConfig, } from "./config-merge";
import { buildConfigForm, } from "./manifest-validator";
import type { PluginConfigSchema, PluginOrigin, } from "./types";

/**
 * Read a plugin's stored config override.
 * @param db - Kysely handle.
 * @param name - Plugin name.
 * @param origin - Origin of the loaded plugin; foreign-origin rows never match.
 * @returns Parsed stored config, or `{}` when absent/unreadable.
 */
export async function readStoredPluginConfig(
  db: Kysely<DB>,
  name: string,
  origin: PluginOrigin,
): Promise<Record<string, unknown>> {
  try {
    const row = await db
      .selectFrom("plugin_state",)
      .select(["config_json",],)
      .where("name", "=", name,)
      .where("origin", "=", origin,)
      .executeTakeFirst();

    return parseStoredPluginConfig(row?.config_json,);
  } catch (error) {
    getLogger().warn({
      message: "Failed to read stored plugin config; using defaults",
      plugin: name,
      error: String(error,),
    },);

    return {};
  }
}

/**
 * The approval state a plugin gets when no admin decision exists yet.
 *
 * Single definition of the origin-scoped rule: only `core` self-approves,
 * `community`/`local` land pending. The loader (`persistPluginState`) and every
 * `plugin_state` row this module creates share it, so the two cannot drift.
 * @param origin - Origin the plugin was loaded from.
 * @returns The status a plugin of that origin gets absent an admin decision.
 */
export function defaultPluginStatus(origin: PluginOrigin,): PluginStatus {
  return origin === "core" ? PluginStatus.Active : PluginStatus.Disabled;
}

/**
 * Resolve sealed secret refs for plugin-side consumption. Use the raw read
 * for admin display, this one before passing config into `onLoad`.
 * @param config - stored config object
 * @param opts - optional key material (tests inject; production uses the SMK)
 */
export async function resolveStoredPluginConfig(
  config: Record<string, unknown>,
  opts?: CredentialKeySource,
): Promise<Record<string, unknown>> {
  // ponytail: top-level string values only; add a deep walk when a plugin nests secrets.
  const out: Record<string, unknown> = {};
  for (const [key, value,] of Object.entries(config,)) {
    out[key] = typeof value === "string" ? await resolveCredential(value, opts,) : value;
  }
  return out;
}

/** Seal write-only config fields before persistence; existing refs pass through. */
export async function sealSecretConfigValues(
  config: Record<string, unknown>,
  schema: PluginConfigSchema,
  opts?: CredentialKeySource,
): Promise<Record<string, unknown>> {
  const out = { ...config, };
  for (const field of buildConfigForm(schema,)) {
    if (!field.writeOnly) { continue; }
    const value = out[field.key];
    if (typeof value === "string" && !value.startsWith(SECRET_REF_PREFIX,)) {
      out[field.key] = await sealCredential(value, opts,);
    }
  }
  return out;
}

/** Redact write-only fields for display; their values are never echoed. */
export function redactSecretConfigValues(
  config: Record<string, unknown>,
  schema: PluginConfigSchema,
): Record<string, unknown> {
  const out = { ...config, };
  for (const field of buildConfigForm(schema,)) {
    if (field.writeOnly && out[field.key] !== undefined) { out[field.key] = REDACTED_MARKER; }
  }
  return out;
}

/** Whether a value carries the redaction marker at any depth. */
function containsRedactedMarker(value: unknown,): boolean {
  if (value === REDACTED_MARKER) { return true; }
  if (Array.isArray(value,)) { return value.some(containsRedactedMarker,); }
  if (typeof value === "object" && value !== null) {
    return Object.values(value,).some(containsRedactedMarker,);
  }
  return false;
}

/**
 * Build the override object a PUT should persist: the submitted body, with
 * stored values kept for schema write-only fields the body leaves out.
 *
 * A whole-object PUT replaces every key it receives, so omitting an untouched
 * write-only field would delete its stored secret. Only absent fields are
 * preserved: an explicitly submitted value (empty string, null, or a new
 * secret) keeps the existing replace/clear semantics. A `[REDACTED]` marker is
 * never kept or stored; it is treated as absent so the real stored value wins.
 * @param submitted - Parsed request body.
 * @param existing - Currently stored override for this (name, origin) row.
 * @param schema - Optional schema; only write-only fields are preserved.
 * @returns The effective override to validate and persist.
 */
export function preserveStoredWriteOnlyConfig(
  submitted: Record<string, unknown>,
  existing: Record<string, unknown>,
  schema?: PluginConfigSchema,
): Record<string, unknown> {
  const effective: Record<string, unknown> = { ...submitted, };
  if (schema === undefined) { return effective; }

  for (const field of buildConfigForm(schema,)) {
    if (!field.writeOnly) { continue; }
    if (containsRedactedMarker(effective[field.key],)) { delete effective[field.key]; }
    if (Object.hasOwn(effective, field.key,) && effective[field.key] !== undefined) { continue; }
    const stored = existing[field.key];
    if (stored !== undefined && !containsRedactedMarker(stored,)) { effective[field.key] = stored; }
  }

  return effective;
}

/**
 * Persist a plugin's config override on its own (name, origin) row.
 *
 * A config write never decides approval. A brand-new row gets the origin
 * default the loader would have written; an existing row keeps the admin's
 * status. Rows are keyed by (name, origin), so a same-named row from another
 * origin is a different row that this write cannot re-point or re-approve.
 * @param db - Kysely handle.
 * @param name - Plugin name.
 * @param stored - Config object to store.
 * @param origin - Origin of the loaded plugin; decides the default only.
 * @param schema - Optional schema; write-only fields are sealed before storage.
 * @param opts - Optional key material (tests inject; production uses the SMK).
 * @throws When the write fails (caller surfaces the error).
 */
export async function writeStoredPluginConfig(
  db: Kysely<DB>,
  name: string,
  stored: Record<string, unknown>,
  origin: PluginOrigin,
  schema?: PluginConfigSchema,
  opts?: CredentialKeySource,
): Promise<void> {
  const toStore = schema === undefined ? stored : await sealSecretConfigValues(stored, schema, opts,);
  const configJson = jsonStringifyOr(toStore,);
  const status = defaultPluginStatus(origin,);
  const enabledAt = status === PluginStatus.Active ? new Date().toISOString() : null;
  await db
    .insertInto("plugin_state",)
    .values({
      name,
      origin,
      status,
      enabled_at: enabledAt,
      config_json: configJson,
    },)
    .onConflict((oc,) =>
      oc.columns(["name", "origin",],).doUpdateSet({ config_json: configJson, },),
    )
    .execute();
}
