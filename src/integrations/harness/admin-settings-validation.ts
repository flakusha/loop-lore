// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Credential-shape and stored-JSON guards shared by the harness admin
 * settings store, the profile CRUD path, the dispatch gate and the route.
 * Split from admin-settings.ts so the store stays inside its code budget.
 * Rejected values are never echoed: the only disclosure is the file-only
 * policy itself.
 */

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
