// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Redacted admin profile records persisted in `system_config`.
 *
 * Credentials ride the file-only `command` argv. A stored record therefore
 * carries only the name, flavor, transport, tier mapping and admin intent —
 * unknown keys (including credential shapes) make the whole row malformed.
 */
import {
  HARNESS_AUTH_MODES,
  HARNESS_CAPABILITIES,
  HARNESS_FLAVORS,
  HARNESS_TIERS,
  HARNESS_TRANSPORTS,
  type HarnessAuthMode,
  type HarnessCapability,
  type HarnessFlavor,
  type HarnessTierId,
  type HarnessTransport,
} from "../../config/schema/harness";

/** One credential-free admin profile record. */
export interface HarnessProfileOverride {
  /** loop-lore-local profile name; never a credential. */
  name: string;
  /** Harness flavor; `validateAcpProfiles` rejects unknown values on save. */
  flavor: HarnessFlavor;
  /** Only ACP stdio is implemented. */
  transport: HarnessTransport;
  /** Proven entitlement auth mode; absent = flavor default. */
  authMode?: HarnessAuthMode;
  /** Tier → concrete model and capabilities; no argv, env or credentials. */
  tiers: Partial<Record<HarnessTierId, { model: string; capabilities: HarnessCapability[] }>>;
  /** Admin intent; false for a draft until a file-backed command exists. */
  enabled: boolean;
}

/** Record keys that are safe to persist. */
const PROFILE_KEYS: Record<string, true> = {
  name: true,
  flavor: true,
  transport: true,
  authMode: true,
  tiers: true,
  enabled: true,
};

/** Tier entry keys that are safe to persist. */
const TIER_KEYS: Record<string, true> = { model: true, capabilities: true, };

/**
 * @param value - parsed JSON value
 * @param keys - allowed keys
 * @returns true for a non-null object with only the given keys.
 */
function isKeyedObject(value: unknown, keys: Record<string, true>,): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return false; }
  return Object.keys(value,).every((key,) => keys[key] === true);
}

/**
 * @param value - candidate tier entry
 * @returns true when the model and capability list are shaped and known.
 */
function isTierEntry(value: unknown,): boolean {
  if (!isKeyedObject(value, TIER_KEYS,)) { return false; }
  if (typeof value.model !== "string" || !Array.isArray(value.capabilities,)) { return false; }
  return value.capabilities.every((cap,) =>
    typeof cap === "string" && HARNESS_CAPABILITIES.includes(cap as HarnessCapability,)
  );
}

/**
 * @param value - candidate tiers map
 * @returns true when every tier key and entry is valid.
 */
function isTierMap(value: unknown,): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return false; }
  return Object.entries(value,).every(([tier, entry,],) =>
    HARNESS_TIERS.includes(tier as HarnessTierId,) && isTierEntry(entry,)
  );
}

/**
 * Parse stored CRUD rows. One malformed entry invalidates the whole row —
 * a partial record could revive a field the file-only policy refuses.
 * @param value - parsed JSON from `system_config`
 * @returns the credential-free records, or null when any entry is malformed.
 */
export function parseStoredProfiles(value: unknown,): HarnessProfileOverride[] | null {
  if (!Array.isArray(value,)) { return null; }
  const out: HarnessProfileOverride[] = [];
  for (const item of value) {
    if (!isKeyedObject(item, PROFILE_KEYS,)) { return null; }
    if (typeof item.name !== "string" || item.name.trim() === "" || typeof item.enabled !== "boolean") { return null; }
    if (typeof item.flavor !== "string" || !HARNESS_FLAVORS.includes(item.flavor as HarnessFlavor,)) { return null; }
    if (typeof item.transport !== "string" || !HARNESS_TRANSPORTS.includes(item.transport as HarnessTransport,)) {
      return null;
    }

    if (
      item.authMode !== undefined &&
      (typeof item.authMode !== "string" || !HARNESS_AUTH_MODES.includes(item.authMode as HarnessAuthMode,))
    ) {
      return null;
    }

    if (!isTierMap(item.tiers,)) { return null; }
    out.push(item as unknown as HarnessProfileOverride,);
  }

  return out;
}
