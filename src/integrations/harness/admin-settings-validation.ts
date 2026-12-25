// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Credential-shape and stored-JSON guards shared by the harness admin
 * settings store, the profile CRUD path, the dispatch gate and the route.
 * Split from admin-settings.ts so the store stays inside its code budget.
 * Rejected values are never echoed: the only disclosure is the file-only
 * policy itself.
 */
import { TOS_USE_CLASSES, type TosUseClass, } from "../../generation/routing/task-signal";
import { TOS_MATRIX_VERSION, } from "./provider-tos-matrix";

/** Machine-readable refusal when a profile has no file-backed command. */
export const FILE_COMMAND_REFUSAL_CODE = "file_command_required";

/**
 * Actionable, credential-free message for a draft profile refusal.
 * @param name - the draft profile name (never its argv or credentials)
 * @returns the shared refusal message used by save, gate and dispatch.
 */
export function fileCommandRequiredMessage(name: string,): string {
  return `harness.acp.profiles["${name}"]: ${FILE_COMMAND_REFUSAL_CODE} — add a command for this profile in config.yaml/toml (credentials are file-only) before enabling or dispatching it`;
}

/** Refusal when a DB-backed settings patch carries credential material. */
export class CredentialInDbSettingsError extends Error {
  /** No parameters — the message never echoes the rejected material. */
  constructor() {
    super("harness admin settings: ACP profile credentials are file-only; no DB credential override is accepted",);
    this.name = "CredentialInDbSettingsError";
  }
}

const CREDENTIAL_KEY =
  /(credential|secret|password|passwd|token|api[-_]?key|authorization|bearer|auth|command|argv|args|env)/i;

const CREDENTIAL_VALUE =
  /(?:^|\s)(?:Bearer\s+\S|sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|github_pat_|xox[baprs]-|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;

/**
 * Reject credential material before any `system_config` write. No rejected
 * key or value is logged or echoed — only the file-only policy is named.
 * @param value - the incoming patch (recursively inspected)
 * @throws {CredentialInDbSettingsError} on a credential-shaped key or value
 */
export function assertNoCredentialMaterial(value: unknown,): void {
  if (typeof value === "string") {
    if (CREDENTIAL_VALUE.test(value,)) { throw new CredentialInDbSettingsError(); }
    return;
  }

  if (typeof value !== "object" || value === null) { return; }
  for (const [key, child,] of Object.entries(value,)) {
    if (CREDENTIAL_KEY.test(key,)) { throw new CredentialInDbSettingsError(); }
    assertNoCredentialMaterial(child,);
  }
}

/**
 * @param acks - validated acknowledgement values
 * @returns the boolean view of the map (inputs are pre-narrowed by the route;
 * validateAcpProfiles has already rejected non-booleans via the merge).
 */
export function normalizeAcks(acks: Record<string, unknown>,): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [name, value,] of Object.entries(acks,)) {
    if (typeof value === "boolean") { out[name] = value; }
  }

  return out;
}

/**
 * @param value - parsed JSON value
 * @returns true when the value is a record whose values are all booleans.
 */
/**
 * Structured audit tags for a free-tier acknowledgement write — no secrets.
 * @param input - the ack triple and decision
 * @returns tags shared by the store audit row.
 */
export function freeTierAckAuditTags(
  input: { version: number; flavor: string; model: string; acknowledged: boolean },
): string[] {
  return [
    "free-tier-tos-ack",
    `version=${input.version}`,
    `flavor=${input.flavor}`,
    `model=${input.model}`,
    `ack=${input.acknowledged}`,
  ];
}

export function isBooleanRecord(value: unknown,): value is Record<string, boolean> {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return false; }
  return Object.values(value,).every((v,) => typeof v === "boolean");
}

/**
 * Use classes a legacy binary non-programming ack covers: every
 * non-programming use except image generation. The legacy fallback is
 * removed once the per-use store has been rewritten everywhere (release
 * after 1.x); `coding` is never covered.
 */
export const LEGACY_NONPROGRAMMING_USES: readonly TosUseClass[] = [
  "chat",
  "roleplay",
  "assistant",
  "background-aux",
  "agentic-tool-use",
];

/** Per-use ack resolver seam; the pool consumes this instead of the binary ack. */
export type AckedUsesFor = (name: string,) => ReadonlySet<TosUseClass>;

const NO_ACKED_USES: ReadonlySet<TosUseClass> = new Set();

/**
 * Map the legacy binary non-programming ack onto the uses it covers.
 * @param acks - legacy ack map (profile/instance name -> acknowledged)
 * @param name - profile/instance name
 * @returns the covered use classes (empty when unacknowledged)
 */
export function legacyAckedUses(acks: Readonly<Record<string, boolean>>, name: string,): ReadonlySet<TosUseClass> {
  return acks[name] === true ? new Set(LEGACY_NONPROGRAMMING_USES,) : NO_ACKED_USES;
}

/**
 * Every acked use for one profile from a raw stored map (composite keys with
 * legacy fallback). This is the pool resolver: callers pass the store map.
 * @param acks - raw stored ack map
 * @param name - profile/instance name
 * @returns the acked use classes
 */
export function ackedUsesFromMap(
  acks: Readonly<Record<string, boolean>>,
  name: string,
): ReadonlySet<TosUseClass> {
  return new Set(TOS_USE_CLASSES.filter((use,) => resolveAckedUse(acks, name, use,)),);
}

/** One parsed composite ack key. */
export interface PerUseAckKey {
  matrixVersion: number;
  profile: string;
  use: TosUseClass;
}

/**
 * Composite ack key: `<matrixVersion>:<profile-or-instance>:<use>`.
 * @param input - matrix version, profile name and use class
 * @returns the stored key
 */
export function perUseAckKey(input: PerUseAckKey,): string {
  return `${input.matrixVersion}:${input.profile}:${input.use}`;
}

/**
 * Parse a stored ack key. The use class is the last segment, so a profile
 * name may itself contain colons; a non-numeric version is not a composite
 * key (it is a legacy profile key).
 * @param key - stored JSON object key
 * @returns the parsed key, or null for a legacy/non-composite key
 */
export function parsePerUseAckKey(key: string,): PerUseAckKey | null {
  const parts = key.split(":",);
  if (parts.length < 3) { return null; }
  const use = parts.at(-1,);
  const version = Number(parts[0],);
  if (!Number.isInteger(version,) || version < 0 || !isTosUseClass(use,)) { return null; }
  return { matrixVersion: version, profile: parts.slice(1, -1,).join(":",), use, };
}

/**
 * @param value - candidate use class
 * @returns true for a member of the closed use taxonomy
 */
export function isTosUseClass(value: unknown,): value is TosUseClass {
  return typeof value === "string" && TOS_USE_CLASSES.includes(value as TosUseClass,);
}

/**
 * Effective ack for one profile and use: an exact current-version key wins
 * (including an explicit false), else the legacy binary ack for the five
 * documented uses. Keys from another matrix version never apply.
 * @param acks - raw stored ack map (composite and/or legacy keys)
 * @param profile - profile/instance name
 * @param use - use class
 * @param matrixVersion - version to resolve at (defaults to the shipped one)
 * @returns whether an ack is in force
 */
export function resolveAckedUse(
  acks: Readonly<Record<string, boolean>>,
  profile: string,
  use: TosUseClass,
  matrixVersion: number = TOS_MATRIX_VERSION,
): boolean {
  const key = perUseAckKey({ matrixVersion, profile, use, },);
  if (Object.hasOwn(acks, key,)) { return acks[key] === true; }
  return acks[profile] === true && LEGACY_NONPROGRAMMING_USES.includes(use,);
}

/**
 * Rewrite one profile's legacy binary entry into explicit composite entries
 * for the current matrix version before a new value is written: a granted
 * legacy ack keeps its five uses granted, a revoked one keeps them revoked,
 * and an already-explicit per-use value is never overwritten.
 * @param acks - raw stored ack map
 * @param profile - profile/instance name
 * @param matrixVersion - version to write at
 * @returns a new map with the legacy entry expanded and removed
 */
export function rewriteLegacyAck(
  acks: Readonly<Record<string, boolean>>,
  profile: string,
  matrixVersion: number,
): Record<string, boolean> {
  const out = { ...acks, };
  const legacy = out[profile];
  delete out[profile];
  if (legacy === undefined) { return out; }
  for (const use of LEGACY_NONPROGRAMMING_USES) {
    const key = perUseAckKey({ matrixVersion, profile, use, },);
    if (!Object.hasOwn(out, key,)) { out[key] = legacy; }
  }

  return out;
}
