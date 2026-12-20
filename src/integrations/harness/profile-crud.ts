// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin ACP profile CRUD. Adds, edits and deletes only redacted profile
 * fields; the spawn argv and every credential remain in the file config.
 * Writes go through `setConfig` like the other harness admin settings, and
 * every accepted change is audited through `recordToolCallAudit`.
 */
import type { Kysely, } from "kysely";
import { getConfigValue, setConfig, } from "../../admin/config";
import { recordToolCallAudit, } from "../../assistant/guard/audit";
import type {
  AcpProfileConfig,
  HarnessAcpConfig,
  HarnessAuthMode,
  HarnessCapability,
  HarnessFlavor,
  HarnessTierId,
  HarnessTransport,
} from "../../config/schema/harness";
import { validateAcpProfiles, } from "../../config/sections/harness";
import type { DB, } from "../../db/schema";
import { safeJsonParse, safeJsonStringify, } from "../../utils";
import {
  assertNoCredentialMaterial,
  FILE_COMMAND_REFUSAL_CODE,
  fileCommandRequiredMessage,
  getHarnessAdminFileConfig,
  HARNESS_SETTINGS_ACKS_KEY,
  HARNESS_SETTINGS_PROFILES_KEY,
  harnessAdminSettings,
} from "./admin-settings";
import type { HarnessProfileOverride, } from "./profile-record";

/** system_config row description for the redacted profile records. */
const PROFILES_DESCRIPTION = "Redacted admin ACP profile overrides (JSON array; file-only command)";
/** system_config row description for the acknowledgement map. */
const ACKS_DESCRIPTION = "Per-profile harness ToS greyzone acknowledgements (JSON object)";
/** Audit tool name: structured tags only, never a credential or argv. */
export const HARNESS_PROFILE_CRUD_AUDIT_TOOL = "harness.profile-crud";

// ponytail: the section validator requires a non-empty argv; drafts borrow a
// transient in-memory sentinel that is never persisted or returned. Upgrade
// when validateAcpProfiles gains a draft-aware mode.
const FILE_COMMAND_SENTINEL = ["__file_only_command_not_persisted__",];

/** Actionable refusal when a profile has no file-backed command. */
export class FileCommandRequiredError extends Error {
  /** Machine-readable refusal code shared with the dispatch gate. */
  readonly code = FILE_COMMAND_REFUSAL_CODE;

  /** @param name - the draft profile name (never its argv or credentials) */
  constructor(name: string,) {
    super(fileCommandRequiredMessage(name,),);
    this.name = "FileCommandRequiredError";
  }
}

/** Redacted changes accepted by the admin profile CRUD endpoints. */
export interface HarnessProfileChanges {
  /** Harness flavor; validated against the shipped flavor list. */
  flavor?: HarnessFlavor;
  /** Transport driving the profile (only ACP stdio is implemented). */
  transport?: HarnessTransport;
  /** Proven entitlement auth mode; absent keeps the stored/file value. */
  authMode?: HarnessAuthMode;
  /** Tier → concrete model and capabilities. */
  tiers?: Partial<Record<HarnessTierId, { model: string; capabilities: HarnessCapability[] }>>;
  /** Admin activation intent; a draft cannot be enabled. */
  enabled?: boolean;
  /** Explicit ToS acknowledgement, stored in the existing ack map. */
  tosGrayzoneAcknowledged?: boolean;
}

/** One CRUD request. Options-object style: no positional booleans. */
export interface HarnessProfileCrudInput {
  action: "add" | "edit" | "delete";
  name: string;
  changes?: HarnessProfileChanges;
}

/**
 * Copy a file profile tier map into the redacted record shape. Capabilities
 * are optional in the file config but required in the stored record.
 * @param base - the file-backed profile, when one exists
 * @returns the redacted tier map.
 */
function inheritedTiers(base: AcpProfileConfig | undefined,): HarnessProfileOverride["tiers"] {
  const out: HarnessProfileOverride["tiers"] = {};
  for (const [tier, cfg,] of Object.entries(base?.tiers ?? {},)) {
    if (cfg !== undefined) { out[tier as HarnessTierId] = { model: cfg.model, capabilities: cfg.capabilities ?? [], }; }
  }

  return out;
}

/**
 * Remove one DB-only record. A file-backed profile cannot be deleted here:
 * its command lives in the file config, so removing only the DB row would
 * leave the binary running under a false promise.
 * @param current - stored records
 * @param name - profile to remove
 * @param fileBacked - whether a file argv exists for the name
 * @throws {Error} when the profile is file-backed or has no stored record
 * @returns the records without that profile.
 */
function deletedRecords(
  current: readonly HarnessProfileOverride[],
  name: string,
  fileBacked: boolean,
): HarnessProfileOverride[] {
  if (fileBacked) { throw new Error(`profile "${name}" is file-backed; remove it from config.yaml/toml`,); }
  if (!current.some((p,) => p.name === name)) { throw new Error(`no admin profile record named "${name}"`,); }
  return current.filter((p,) => p.name !== name);
}

/**
 * Add one redacted record, inheriting redacted fields from a file profile
 * when the name is file-backed.
 * @param current - stored records
 * @param name - profile name
 * @param changes - requested redacted changes
 * @param fileBacked - whether a file argv exists for the name
 * @throws {Error} when the name already has a record or required fields are missing
 * @returns the records with the new entry appended.
 */
function addedRecords(
  current: readonly HarnessProfileOverride[],
  name: string,
  changes: HarnessProfileChanges,
  fileBacked: boolean,
): HarnessProfileOverride[] {
  if (current.some((p,) => p.name === name)) {
    throw new Error(`profile "${name}" already has an admin record; use edit`,);
  }

  if (!fileBacked && (changes.flavor === undefined || changes.transport === undefined || changes.tiers === undefined)) {
    throw new Error("adding a profile requires flavor, transport and tiers",);
  }

  const base = getHarnessAdminFileConfig().profiles.find((p,) => p.name === name);
  return [...current, {
    name,
    flavor: changes.flavor ?? base?.harness ?? "omp",
    transport: changes.transport ?? base?.transport ?? "acp",
    ...((changes.authMode ?? base?.authMode) !== undefined ? { authMode: changes.authMode ?? base?.authMode, } : {}),
    tiers: changes.tiers ?? inheritedTiers(base,),
    enabled: fileBacked ? (changes.enabled ?? true) : false,
  },];
}

/**
 * Merge redacted changes into one stored record.
 * @param current - stored records
 * @param name - profile to edit
 * @param changes - requested redacted changes
 * @throws {Error} when no stored record matches the name
 * @returns the records with that entry updated.
 */
function editedRecords(
  current: readonly HarnessProfileOverride[],
  name: string,
  changes: HarnessProfileChanges,
): HarnessProfileOverride[] {
  const base = current.find((p,) => p.name === name);
  if (base === undefined) { throw new Error(`no admin profile record named "${name}"`,); }
  const updated: HarnessProfileOverride = {
    ...base,
    ...(changes.flavor !== undefined ? { flavor: changes.flavor, } : {}),
    ...(changes.transport !== undefined ? { transport: changes.transport, } : {}),
    ...(changes.authMode !== undefined ? { authMode: changes.authMode, } : {}),
    ...(changes.tiers !== undefined ? { tiers: changes.tiers, } : {}),
    ...(changes.enabled !== undefined ? { enabled: changes.enabled, } : {}),
  };

  return current.map((p,) => p.name === name ? updated : p);
}

/**
 * Build the next redacted records for one action. No command, env or
 * credential field ever enters this array.
 * @param input - the CRUD action and redacted changes
 * @returns the next records in insertion order.
 * @throws {FileCommandRequiredError} when a draft is enabled.
 */
function nextRecords(input: HarnessProfileCrudInput,): HarnessProfileOverride[] {
  const current = harnessAdminSettings.getProfiles();
  const fileBacked = harnessAdminSettings.hasFileCommand(input.name,);
  const changes = input.changes ?? {};
  if (changes.enabled === true && !fileBacked) { throw new FileCommandRequiredError(input.name,); }
  if (input.action === "delete") { return deletedRecords(current, input.name, fileBacked,); }
  if (input.action === "add") { return addedRecords(current, input.name, changes, fileBacked,); }
  return editedRecords(current, input.name, changes,);
}

/**
 * Merge the redacted records with the real file profiles and run the section
 * validator. `enabled` is forced true so drafts are checked too — their
 * sentinel argv is in-memory only and never written anywhere.
 * @param records - the next redacted records
 * @param acks - the proposed acknowledgement map
 * @returns the config handed to `validateAcpProfiles`.
 */
function validatedConfig(records: HarnessProfileOverride[], acks: Record<string, boolean>,): HarnessAcpConfig {
  const byName = new Map(records.map((p,) => [p.name, p,]),);
  const decorate = (base: AcpProfileConfig,): AcpProfileConfig => {
    const record = byName.get(base.name,);
    const merged: AcpProfileConfig = record === undefined ? base : {
      ...base,
      harness: record.flavor,
      transport: record.transport,
      ...(record.authMode !== undefined ? { authMode: record.authMode, } : {}),
      tiers: record.tiers,
    };

    return base.name in acks ? { ...merged, tosGrayzoneAcknowledged: acks[base.name], } : merged;
  };

  const profiles = getHarnessAdminFileConfig().profiles.map(decorate,);
  for (const record of records) {
    if (profiles.some((p,) => p.name === record.name)) { continue; }
    profiles.push({
      name: record.name,
      command: [...FILE_COMMAND_SENTINEL,],
      harness: record.flavor,
      transport: record.transport,
      ...(record.authMode !== undefined ? { authMode: record.authMode, } : {}),
      tiers: record.tiers,
      fs: false,
      tosGrayzoneAcknowledged: acks[record.name] ?? false,
    },);
  }

  return { enabled: true, profiles, };
}

/**
 * Read and normalize the existing ack map so an edit cannot drop unrelated
 * acks and a delete cannot leave a stale one behind.
 * @param db - database handle
 * @param name - profile being changed
 * @param value - new ack, or undefined to remove the entry
 * @returns the proposed ack map.
 */
async function nextAcks(
  db: Kysely<DB>,
  name: string,
  value: boolean | undefined,
): Promise<Record<string, boolean>> {
  const raw = await getConfigValue(db, HARNESS_SETTINGS_ACKS_KEY,);
  const parsed = raw === undefined ? null : safeJsonParse<unknown>(raw,);
  const source = parsed?.ok ? parsed.value : {};
  const acks: Record<string, boolean> = {};
  if (typeof source === "object" && source !== null && !Array.isArray(source,)) {
    for (const [key, entry,] of Object.entries(source,)) {
      if (typeof entry === "boolean") { acks[key] = entry; }
    }
  }

  if (value === undefined) { delete acks[name]; }
  else { acks[name] = value; }

  return acks;
}

/**
 * Persist one admin profile CRUD action through `system_config`, validate the
 * merged profiles and audit the accepted change.
 * @param db - database handle
 * @param input - action, profile name and redacted changes
 * @returns the effective view after the save.
 * @throws {CredentialInDbSettingsError} for credential-shaped patches.
 * @throws {FileCommandRequiredError} when a draft is enabled.
 * @throws {Error} for malformed changes or a profile that fails validation.
 */
export async function saveHarnessProfile(
  db: Kysely<DB>,
  input: HarnessProfileCrudInput,
): Promise<ReturnType<typeof harnessAdminSettings.get>> {
  assertNoCredentialMaterial(input,);
  if (typeof input.name !== "string" || input.name.trim() === "") {
    throw new Error("harness profile CRUD requires a profile name",);
  }

  const records = nextRecords(input,);
  const ackValue = input.action === "delete" ? undefined : input.changes?.tosGrayzoneAcknowledged;
  const acks = await nextAcks(db, input.name, ackValue,);
  validateAcpProfiles(validatedConfig(records, acks,),);

  const json = safeJsonStringify(records,);
  if (!json.ok) { throw new Error("harness.acp.profiles: values are not JSON-serializable",); }
  const acksJson = safeJsonStringify(acks,);
  if (!acksJson.ok) { throw new Error("harness.acp.tos_acknowledgements: values are not JSON-serializable",); }

  await setConfig(db, HARNESS_SETTINGS_PROFILES_KEY, json.value, PROFILES_DESCRIPTION,);
  await setConfig(db, HARNESS_SETTINGS_ACKS_KEY, acksJson.value, ACKS_DESCRIPTION,);
  harnessAdminSettings.update({ profiles: records, acks, },);

  await recordToolCallAudit(db, {
    tool: HARNESS_PROFILE_CRUD_AUDIT_TOOL,
    chatId: "",
    userId: "",
    verdict: "allowed",
    rationale: `harness profile ${input.action} for ${input.name}`,
    escalationAttempt: false,
    requiredRole: null,
    tags: [
      `action=${input.action}`,
      `profile=${input.name}`,
      `file-backed=${harnessAdminSettings.hasFileCommand(input.name,)}`,
    ],
    durationMs: 0,
  },);

  return harnessAdminSettings.get();
}
