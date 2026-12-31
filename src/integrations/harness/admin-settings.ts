// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 510
// Cohesive harness settings store: file, effective view and persistence live together.

/**
 * Harness admin settings store (TASK-harness-provider-tos-usage-class-matrix
 * + TASK-harness-tos-acknowledgement-frontend-confirmation).
 *
 * The admin harness panel reads `harness.acp` through this store instead of
 * the file config alone, mirroring `src/nsfw/runtime-config.ts`:
 *
 * - the FILE layer (`harness.acp` in config.yaml/toml) seeds the store at
 *   boot (`initHarnessAdminSettings` from server start);
 * - the OVERRIDE layer (two `system_config` rows written by the admin
 *   harness settings endpoint via `setConfig`) re-applies at startup and on
 *   every save, so an admin toggle survives restarts and a config-file
 *   reload cannot undo it;
 * - reads always see the effective view: override when present, else file.
 *   An unseeded store reads as the code defaults (disabled, no profiles),
 *   so tests stay deterministic without touching ambient config files.
 *
 * The dispatch guard keeps reading `cfg.tosGrayzoneAcknowledged` from the
 * profile config unchanged; this module only models what the admin surface
 * shows and persists. No restart-required classification: the store is
 * updated directly on save (same contract as admin-nsfw.ts).
 */

import type { Kysely, } from "kysely";
import { getConfigValue, setConfig, } from "../../admin/config";
import { recordToolCallAudit, } from "../../assistant/guard/audit";
import type { AcpProfileConfig, HarnessAcpConfig, HarnessTransport, } from "../../config/schema/harness";
import { validateAcpProfiles, } from "../../config/sections/harness";
import type { DB, } from "../../db/schema";
import { TOS_USE_CLASSES, type TosUseClass, } from "../../generation/routing/task-signal";
import { safeJsonParse, safeJsonStringify, } from "../../utils";
import {
  assertNoCredentialMaterial,
  freeTierAckAuditTags,
  isBooleanRecord,
  isTosUseClass,
  LEGACY_NONPROGRAMMING_USES,
  normalizeAcks,
  parsePerUseAckKey,
  perUseAckKey,
  resolveAckedUse,
  rewriteLegacyAck,
} from "./admin-settings-validation";
import { freeTierAckKey, type FreeTierTosAck, } from "./free-tier-tos";
import { type HarnessProfileOverride, parseStoredProfiles, } from "./profile-record";
import {
  entitlementForAuthMode,
  providerTosApplicability,
  type TosConfidence,
  type TosSourceKind,
  type TosVerdict,
} from "./provider-tos";
import { TOS_MATRIX_VERSION, } from "./provider-tos-matrix";
export {
  assertNoCredentialMaterial,
  CredentialInDbSettingsError,
  FILE_COMMAND_REFUSAL_CODE,
  fileCommandRequiredMessage,
} from "./admin-settings-validation";

/** system_config key holding the ACP master switch ("true"/"false"). */
export const HARNESS_SETTINGS_ENABLED_KEY = "harness.acp.enabled";

/**
 * system_config key holding the per-profile ToS greyzone acknowledgements
 * as a JSON object: `{ "<profile name>": boolean }`. An explicit value
 * wins: `false` revokes a file-level ack; absent keys fall back to it.
 */
export const HARNESS_SETTINGS_ACKS_KEY = "harness.acp.tos_acknowledgements";

/**
 * system_config key holding free-tier ToS acknowledgements as a JSON object
 * keyed by `version:flavor:model` (see `freeTierAckKey`).
 */
export const HARNESS_SETTINGS_FREE_TIER_ACKS_KEY = "harness.acp.free_tier_tos_acknowledgements";

/**
 * system_config key holding per-profile NON-programming ToS
 * acknowledgements as a JSON object: `{ "<profile name>": boolean }`.
 * Second key beside the programming grayzone acks above — existing rows
 * must not silently widen to chat/RPG/general surfaces. Explicit `false`
 * revokes; absent falls back to false (no file-layer flag exists).
 */
export const HARNESS_SETTINGS_NONPROGRAMMING_ACKS_KEY = "harness.acp.nonprogramming_tos_acknowledgements";

/** system_config key holding the redacted admin profile CRUD records as JSON. */
export const HARNESS_SETTINGS_PROFILES_KEY = "harness.acp.profiles";

// Refusal codes/messages and credential guards: see ./admin-settings-validation.ts.

// TODO(operator, 2026-12-05): ACP profile credentials stay FILE-ONLY — they
// ride the `command` argv. CRUD stores redacted fields only and refuses
// credential-shaped patches; do not add a DB credential channel without an
// operator secret-storage decision.
/** One use-class row of the admin ToS checklist (verdict + provenance + ack). */
export interface HarnessUseSettingsView {
  /** Use class. */
  use: TosUseClass;
  /** Matrix verdict: `allowed`, `denied` (never ackable), or `unknown` (ackable). */
  verdict: TosVerdict;
  /** True when an ack for this exact use at the shipped matrix version is in force. */
  acknowledged: boolean;
  /** How an admin may opt in (`admin-ack` / `none`). */
  optIn: string;
  /** How firmly the verdict is backed. */
  confidence: TosConfidence;
  /** Where the classification came from. */
  sourceKind: TosSourceKind;
  /** Upstream doc URL, when one is known. */
  sourceUrl?: string;
  /** ISO date the classification took effect, when known. */
  effectiveFrom?: string;
  /** Locale key (`harness.tos.use.note.*`) of the per-use notice. */
  noteKey?: string;
  /** Exact store key a toggle writes: `<matrixVersion>:<profile>:<use>`. */
  ackKey: string;
}

/** One configured profile as the admin settings surface sees it. Redacted: no command, env or credential material. */
export interface HarnessProfileSettingsView {
  name: string;
  /** The profile's `harness` flavor, defaulted to `"omp"` when omitted. */
  flavor: string;
  /** Proven auth mode from file config, when the profile declares one. */
  authMode?: string;
  /** Transport driving the profile; defaults to acp when omitted in file config. */
  transport: HarnessTransport;
  tosGrayzoneAcknowledged: boolean;
  /** Non-programming (chat/RPG/general) ToS acknowledgement in force: every legacy use acked. */
  nonprogrammingTosAcknowledged: boolean;
  /** Per-use ToS checklist (verdict, provenance, effective ack). */
  tosUses: HarnessUseSettingsView[];
  /** Admin intent; a DB-only profile stays disabled until a file command exists. */
  enabled: boolean;
  /** True when the name has no file-backed argv — dispatch must refuse it. */
  fileCommandRequired: boolean;
}

/**
 * Harness profile config fields whose values are secret-bearing: the spawn
 * argv (credentials and profile selection ride there) and MCP server env
 * entries. They stay file-only; the admin settings view exposes metadata and
 * availability, never these values.
 */
export const HARNESS_SECRET_PROFILE_FIELDS = ["command", "mcpServers[].env",] as const;
/** Effective harness admin settings (override layer wins over the file). */
export interface HarnessAdminSettingsView {
  enabled: boolean;
  profiles: HarnessProfileSettingsView[];
}

/** Override-layer fields a save may replace; absent fields stay untouched. */
interface HarnessSettingsPatch {
  enabled?: boolean;
  acks?: Record<string, boolean>;
  freeTierAcks?: Record<string, boolean>;
  nonprogrammingAcks?: Record<string, boolean>;
  profiles?: HarnessProfileOverride[];
}

interface HarnessSettingsStoreState {
  seeded: boolean;
  file: HarnessAcpConfig;
  enabledOverride: boolean | null;
  acks: Record<string, boolean>;
  freeTierAcks: Record<string, boolean>;
  nonprogrammingAcks: Record<string, boolean>;
  profiles: HarnessProfileOverride[];
}

/** Unseeded defaults shared by construction and reset. */
function emptySettingsState(): HarnessSettingsStoreState {
  return {
    seeded: false,
    file: { enabled: false, profiles: [], },
    enabledOverride: null,
    acks: {},
    freeTierAcks: {},
    nonprogrammingAcks: {},
    profiles: [],
  };
}

/** Singleton store — mirrors NsfwRuntimeConfigStore (no module-level drift). */
class HarnessAdminSettingsStore {
  private state: HarnessSettingsStoreState = emptySettingsState();

  /** Seed the file layer (idempotent; later calls refresh the file view). */
  init(file: HarnessAcpConfig,): void {
    this.state.seeded = true;
    this.state.file = file;
  }

  /** Apply an admin save to the override layer. */
  update(patch: HarnessSettingsPatch,): void {
    if (patch.enabled !== undefined) { this.state.enabledOverride = patch.enabled; }
    if (patch.acks !== undefined) { this.state.acks = { ...patch.acks, }; }
    if (patch.freeTierAcks !== undefined) { this.state.freeTierAcks = { ...patch.freeTierAcks, }; }
    if (patch.nonprogrammingAcks !== undefined) {
      this.state.nonprogrammingAcks = { ...patch.nonprogrammingAcks, };
    }

    if (patch.profiles !== undefined) { this.state.profiles = [...patch.profiles,]; }
  }

  /** Effective view: override when present, else the file layer. */
  get(): HarnessAdminSettingsView {
    const overrides = new Map(this.state.profiles.map((p,) => [p.name, p,]),);
    const profiles: HarnessProfileSettingsView[] = [
      ...this.state.file.profiles.map((p,) =>
        this.profileView({ base: p, override: overrides.get(p.name,), fileBacked: this.hasFileCommand(p.name,), },)
      ),
      ...this.state.profiles
        .filter((r,) => !this.state.file.profiles.some((p,) => p.name === r.name))
        .map((r,) => this.profileView({ base: undefined, override: r, fileBacked: false, },)),
    ];

    return { enabled: this.state.enabledOverride ?? this.state.file.enabled, profiles, };
  }

  /** Raw file layer (config-shaped), for save paths that must re-validate the real profiles. */
  getFile(): HarnessAcpConfig {
    return this.state.file;
  }

  /** Free-tier acks keyed by `version:flavor:model`. */
  getFreeTierAcks(): Readonly<Record<string, boolean>> {
    return this.state.freeTierAcks;
  }

  /** Non-programming acks keyed by `<matrixVersion>:<profile>:<use>`. */
  getNonprogrammingAcks(): Readonly<Record<string, boolean>> {
    return this.state.nonprogrammingAcks;
  }

  /** Redacted CRUD records in insertion order (read-only snapshot). */
  getProfiles(): readonly HarnessProfileOverride[] {
    return this.state.profiles;
  }

  /** Whether a profile name carries a real file-backed argv. */
  hasFileCommand(name: string,): boolean {
    return this.state.file.profiles.some((p,) => p.name === name && p.command.length > 0);
  }

  /** Whether the file layer has been seeded (boot availability check). */
  isSeeded(): boolean {
    return this.state.seeded;
  }

  /** Reset to unseeded defaults. Dev/test only. */
  reset(): void {
    this.state = emptySettingsState();
  }

  /** An explicit override wins; otherwise the file flag decides. */
  private profileView(input: {
    base: AcpProfileConfig | undefined;
    override: HarnessProfileOverride | undefined;
    fileBacked: boolean;
  },): HarnessProfileSettingsView {
    const { base, override, fileBacked, } = input;
    const name = base?.name ?? override?.name ?? "";
    const flavor = override?.flavor ?? base?.harness ?? "omp";
    const authMode = override?.authMode ?? base?.authMode;
    const row = providerTosApplicability(flavor, entitlementForAuthMode(authMode,),);
    const tosUses: HarnessUseSettingsView[] = TOS_USE_CLASSES.map((use,) => {
      const applicability = row.uses[use];
      return {
        use,
        verdict: applicability.verdict,
        acknowledged: resolveAckedUse(this.state.nonprogrammingAcks, name, use,),
        ackKey: perUseAckKey({ matrixVersion: TOS_MATRIX_VERSION, profile: name, use, },),
        optIn: applicability.optIn,
        confidence: applicability.confidence,
        sourceKind: applicability.sourceKind,
        ...(applicability.sourceUrl !== undefined ? { sourceUrl: applicability.sourceUrl, } : {}),
        ...(applicability.effectiveFrom !== undefined ? { effectiveFrom: applicability.effectiveFrom, } : {}),
        ...(applicability.noteKey !== undefined ? { noteKey: applicability.noteKey, } : {}),
      };
    },);

    return {
      name,
      flavor,
      authMode,
      transport: override?.transport ?? base?.transport ?? "acp",
      tosGrayzoneAcknowledged: this.state.acks[name] ?? base?.tosGrayzoneAcknowledged ?? false,
      // Summary only, never a gate: every legacy non-programming use the
      // matrix marks `unknown` is acked (and at least one is). `allowed`
      // uses need no ack and `denied` uses are never ackable, so neither is
      // required; with nothing required there is no ack in force.
      nonprogrammingTosAcknowledged: (() => {
        const required = LEGACY_NONPROGRAMMING_USES.filter((use,) =>
          tosUses.find((u,) => u.use === use)?.verdict === "unknown"
        );

        return required.length > 0 &&
          required.every((use,) => resolveAckedUse(this.state.nonprogrammingAcks, name, use,));
      })(),
      tosUses,
      enabled: fileBacked ? (override?.enabled ?? true) : (override?.enabled ?? false),
      fileCommandRequired: !fileBacked,
    };
  }
}

export const harnessAdminSettings = new HarnessAdminSettingsStore();

/**
 * Seed the store's file layer from the loaded `harness.acp` config. Called
 * once during server start.
 * @param acp - the file-config `harness.acp` section
 * @returns {void}
 */
export function initHarnessAdminSettings(acp: HarnessAcpConfig,): void {
  harnessAdminSettings.init(acp,);
}

/**
 * Read the effective (file + admin override) harness admin settings.
 * @returns {HarnessAdminSettingsView} the effective view.
 */
export function getHarnessAdminSettings(): HarnessAdminSettingsView {
  return harnessAdminSettings.get();
}

/**
 * Whether the admin settings store has been seeded with the file layer
 * (`initHarnessAdminSettings`, server boot). Dispatch-time availability
 * check for the no-downgrade fallback: while false, consumers fall back to
 * the raw file config — the store's unavailability never widens access
 * (BUG-admin-settings-overrides-never-reach-the-harness-dispatch-gu).
 * @returns true once the file layer is seeded.
 */
export function isHarnessAdminSettingsSeeded(): boolean {
  return harnessAdminSettings.isSeeded();
}

/**
 * Read the raw file-layer `harness.acp` config the store was seeded with —
 * the save path re-validates against these real profiles (the shaped view
 * drops command/tiers on purpose).
 * @returns {HarnessAcpConfig} the file config.
 */
export function getHarnessAdminFileConfig(): HarnessAcpConfig {
  return harnessAdminSettings.getFile();
}

/**
 * Overlay the persisted admin overrides from `system_config` onto the store.
 * Called once during server start so a saved toggle survives restart.
 * Malformed rows are ignored (defaults keep flowing), mirroring
 * `applyStoredNsfwConfig`.
 * @param db - database handle
 * @returns {Promise<void>}
 */
export async function applyStoredHarnessSettings(db: Kysely<DB>,): Promise<void> {
  const patch: HarnessSettingsPatch = {};

  const enabledRaw = await getConfigValue(db, HARNESS_SETTINGS_ENABLED_KEY,);
  if (enabledRaw === "true") { patch.enabled = true; }
  if (enabledRaw === "false") { patch.enabled = false; }

  const acksRaw = await getConfigValue(db, HARNESS_SETTINGS_ACKS_KEY,);
  if (acksRaw !== undefined) {
    const parsed = safeJsonParse<unknown>(acksRaw,);
    if (parsed.ok && isBooleanRecord(parsed.value,)) { patch.acks = parsed.value; }
  }

  const freeAcksRaw = await getConfigValue(db, HARNESS_SETTINGS_FREE_TIER_ACKS_KEY,);
  if (freeAcksRaw !== undefined) {
    const parsed = safeJsonParse<unknown>(freeAcksRaw,);
    if (parsed.ok && isBooleanRecord(parsed.value,)) { patch.freeTierAcks = parsed.value; }
  }

  const nonprogrammingRaw = await getConfigValue(db, HARNESS_SETTINGS_NONPROGRAMMING_ACKS_KEY,);
  if (nonprogrammingRaw !== undefined) {
    const parsed = safeJsonParse<unknown>(nonprogrammingRaw,);
    if (parsed.ok && isBooleanRecord(parsed.value,)) { patch.nonprogrammingAcks = parsed.value; }
  }

  const profiles = await readStoredProfiles(db,);
  if (profiles !== undefined) { patch.profiles = profiles; }

  if (
    patch.enabled !== undefined || patch.acks !== undefined || patch.freeTierAcks !== undefined ||
    patch.nonprogrammingAcks !== undefined || patch.profiles !== undefined
  ) {
    harnessAdminSettings.update(patch,);
  }
}

/** Reset the store to unseeded defaults. Dev/test only. */
export function resetHarnessAdminSettings(): void {
  harnessAdminSettings.reset();
}

/**
 * Read the stored CRUD records; a malformed row is ignored (defaults keep
 * flowing, the same leniency as the other harness override rows).
 * @param db - database handle
 * @returns the records, or undefined when the row is absent or malformed.
 */
async function readStoredProfiles(db: Kysely<DB>,): Promise<HarnessProfileOverride[] | undefined> {
  const raw = await getConfigValue(db, HARNESS_SETTINGS_PROFILES_KEY,);
  if (raw === undefined) { return undefined; }
  const parsed = safeJsonParse<unknown>(raw,);
  return parsed.ok ? (parseStoredProfiles(parsed.value,) ?? undefined) : undefined;
}

/** Redacted CRUD records as stored (read-only snapshot). */
export function getHarnessProfileOverrides(): readonly HarnessProfileOverride[] {
  return harnessAdminSettings.getProfiles();
}

/** Whether a name exists only as a DB record with no file-backed argv. */
export function isHarnessProfileDraft(name: string,): boolean {
  return harnessAdminSettings.getProfiles().some((p,) => p.name === name) &&
    !harnessAdminSettings.hasFileCommand(name,);
}

/** Description stamped onto the two harness system_config rows. */
const ENABLED_DESCRIPTION = "Enable the ACP harness integration (admin harness panel)";
const ACKS_DESCRIPTION = "Per-profile harness ToS greyzone acknowledgements (JSON object)";
const FREE_TIER_ACKS_DESCRIPTION = "Free-tier ToS acknowledgements keyed by version:flavor:model (JSON object)";
const NONPROGRAMMING_ACKS_DESCRIPTION = "Per-profile harness non-programming ToS acknowledgements (JSON object)";

/** Audit tool name for free-tier acknowledgements (structured tags, no secrets). */
export const FREE_TIER_TOS_AUDIT_TOOL = "harness.free-tier-tos-ack";

/** Audit tool name for non-programming acknowledgements (structured tags, no secrets). */
export const NONPROGRAMMING_TOS_AUDIT_TOOL = "harness.nonprogramming-tos-ack";

/**
 * Persist an admin settings patch through the existing config save path
 * (`setConfig` into `system_config`) — the mechanism every admin section
 * uses — after round-tripping the acknowledgement values through
 * `validateAcpProfiles`. The acknowledgements map REPLACES the stored map,
 * so re-confirming is idempotent and an omitted field changes nothing.
 * @param db - database handle
 * @param patch - enabled flag and/or per-profile acknowledgement values
 * @returns {Promise<HarnessAdminSettingsView>} the effective view after the save.
 * @throws {Error} When an acknowledgement names an unknown profile or the
 * merged profile list fails `validateAcpProfiles` — nothing persists.
 */
export async function saveHarnessAdminSettings(
  db: Kysely<DB>,
  patch: { enabled?: boolean; acknowledgements?: Record<string, unknown> },
): Promise<HarnessAdminSettingsView> {
  assertNoCredentialMaterial(patch,);
  const file = getHarnessAdminFileConfig();
  const knownNames = new Set(file.profiles.map((p,) => p.name),);

  if (patch.acknowledgements !== undefined) {
    for (const name of Object.keys(patch.acknowledgements,)) {
      if (!knownNames.has(name,)) {
        throw new Error(`harness.acp.tos_acknowledgements: no configured profile named "${name}"`,);
      }
    }

    const acks = patch.acknowledgements;

    // Round-trip gate: inject the RAW acknowledgement values into the file
    // profiles and run the section validator. `enabled` is forced TRUE —
    // the validator skips profile checks while the switch is off, but the
    // dispatch guard consults the ack exactly when the integration is on,
    // so a non-boolean must throw here, before anything is written.
    const merged: HarnessAcpConfig = {
      enabled: true,
      profiles: file.profiles.map((p,) => {
        if (!(p.name in acks)) { return p as AcpProfileConfig; }
        return { ...p, tosGrayzoneAcknowledged: acks[p.name], } as AcpProfileConfig;
      },),
    };

    validateAcpProfiles(merged,);
    const acksJson = safeJsonStringify(acks,);
    if (!acksJson.ok) {
      throw new Error("harness.acp.tos_acknowledgements: values are not JSON-serializable",);
    }

    await setConfig(db, HARNESS_SETTINGS_ACKS_KEY, acksJson.value, ACKS_DESCRIPTION,);
  }

  if (patch.enabled !== undefined) {
    await setConfig(db, HARNESS_SETTINGS_ENABLED_KEY, String(patch.enabled,), ENABLED_DESCRIPTION,);
  }

  harnessAdminSettings.update({
    enabled: patch.enabled,
    acks: patch.acknowledgements === undefined ? undefined : normalizeAcks(patch.acknowledgements,),
  },);

  return harnessAdminSettings.get();
}

/** Read the stored free-tier acks (composite key → boolean). */
export function getFreeTierTosAcks(): Readonly<Record<string, boolean>> {
  return harnessAdminSettings.getFreeTierAcks();
}

/**
 * Resolve one structured ack by its flavor/model/version triple.
 * @param input - the triple to look up
 * @returns the ack, or null when no matching key is stored.
 */
export function readFreeTierTosAck(input: {
  flavor: string;
  model: string;
  version: number;
},): FreeTierTosAck | null {
  const key = freeTierAckKey(input,);
  return harnessAdminSettings.getFreeTierAcks()[key] === true
    ? { version: input.version, flavor: input.flavor, model: input.model, }
    : null;
}

/**
 * Persist one free-tier ToS acknowledgement and audit it. Only the ack's
 * composite key changes; an explicit `false` revokes that one ack. The audit
 * row carries the triple and the decision — no credentials or prompt text.
 * @param db - database handle
 * @param input - flavor/model/version and whether the admin acknowledged
 * @returns {Promise<void>}
 */
export async function saveFreeTierTosAck(
  db: Kysely<DB>,
  input: { flavor: string; model: string; version: number; acknowledged: boolean },
): Promise<void> {
  const key = freeTierAckKey(input,);
  const merged = { ...harnessAdminSettings.getFreeTierAcks(), [key]: input.acknowledged, };
  const json = safeJsonStringify(merged,);
  if (!json.ok) {
    throw new Error("harness.free_tier_tos_acknowledgements: values are not JSON-serializable",);
  }

  await setConfig(db, HARNESS_SETTINGS_FREE_TIER_ACKS_KEY, json.value, FREE_TIER_ACKS_DESCRIPTION,);
  harnessAdminSettings.update({ freeTierAcks: merged, },);

  await recordToolCallAudit(db, {
    tool: FREE_TIER_TOS_AUDIT_TOOL,
    chatId: "",
    userId: "",
    verdict: input.acknowledged ? "allowed" : "denied",
    rationale: `free-tier ToS acknowledgement ${
      input.acknowledged ? "recorded" : "revoked"
    } for ${input.flavor}/${input.model} v${input.version}`,
    escalationAttempt: false,
    requiredRole: null,
    tags: freeTierAckAuditTags(input,),
    durationMs: 0,
  },);
}

/** Read the raw stored non-programming acks (legacy profile keys and composite `<version>:<profile>:<use>` keys). */
export function getNonprogrammingTosAcks(): Readonly<Record<string, boolean>> {
  return harnessAdminSettings.getNonprogrammingAcks();
}

/**
 * Effective ack for one profile/use at the shipped matrix version: an exact
 * current-version key wins (explicit false revokes), else the legacy binary
 * ack covers its five documented uses. A key from another matrix version
 * never applies.
 * @param profile - profile/instance name
 * @param use - use class
 * @returns whether an ack is in force
 */
export function nonprogrammingUseAcked(profile: string, use: TosUseClass,): boolean {
  return resolveAckedUse(harnessAdminSettings.getNonprogrammingAcks(), profile, use,);
}

/**
 * Every acked use for one profile (pool resolver).
 * @param profile - profile/instance name
 * @returns the acked use classes
 */
export function ackedUsesForProfile(profile: string,): ReadonlySet<TosUseClass> {
  return new Set(TOS_USE_CLASSES.filter((use,) => nonprogrammingUseAcked(profile, use,)),);
}

/**
 * Validate one per-use ack write: known profile, known use, and the use must
 * be `unknown` (an `allowed` use needs no ack; a `denied` use is never
 * ackable).
 * @param profile - profile name
 * @param use - use class
 * @throws {Error} when the profile/use is unknown or the verdict is not `unknown`
 */
function validateNonprogrammingAck(profile: string, use: TosUseClass,): void {
  if (!isTosUseClass(use,)) {
    throw new Error(`harness.acp.nonprogramming_tos_acknowledgements: unknown use class "${String(use,)}"`,);
  }

  const viewProfile = harnessAdminSettings.get().profiles.find((p,) => p.name === profile);
  if (viewProfile === undefined) {
    throw new Error(`harness.acp.nonprogramming_tos_acknowledgements: no configured profile named "${profile}"`,);
  }

  const verdict = viewProfile.tosUses.find((u,) => u.use === use)?.verdict;
  if (verdict !== "unknown") {
    throw new Error(
      `harness.acp.nonprogramming_tos_acknowledgements: use "${use}" is ${
        verdict ?? "not applicable"
      } for profile "${profile}" and cannot be acknowledged`,
    );
  }
}

/**
 * Persist the ack map and refresh the store.
 * @param db - database handle
 * @param acks - complete map to store
 * @returns {Promise<void>}
 */
async function persistNonprogrammingAcks(db: Kysely<DB>, acks: Record<string, boolean>,): Promise<void> {
  const json = safeJsonStringify(acks,);
  if (!json.ok) {
    throw new Error("harness.nonprogramming_tos_acknowledgements: values are not JSON-serializable",);
  }

  await setConfig(db, HARNESS_SETTINGS_NONPROGRAMMING_ACKS_KEY, json.value, NONPROGRAMMING_ACKS_DESCRIPTION,);
  harnessAdminSettings.update({ nonprogrammingAcks: acks, },);
}

/**
 * Record one per-use ack in the audit log: structured tags only, no prompt
 * or credential text.
 * @param db - database handle
 * @param input - profile, flavor, use, version and decision
 * @returns {Promise<void>}
 */
async function auditNonprogrammingAck(
  db: Kysely<DB>,
  input: { profile: string; flavor: string; use: TosUseClass; acknowledged: boolean },
): Promise<void> {
  await recordToolCallAudit(db, {
    tool: NONPROGRAMMING_TOS_AUDIT_TOOL,
    chatId: "",
    userId: "",
    verdict: input.acknowledged ? "allowed" : "denied",
    rationale: `non-programming ToS acknowledgement ${
      input.acknowledged ? "recorded" : "revoked"
    } for profile ${input.profile} use ${input.use} (matrix v${TOS_MATRIX_VERSION})`,
    escalationAttempt: false,
    requiredRole: null,
    tags: [
      "nonprogramming-tos-ack",
      `profile=${input.profile}`,
      `flavor=${input.flavor}`,
      `use=${input.use}`,
      `matrixVersion=${TOS_MATRIX_VERSION}`,
      `ack=${input.acknowledged}`,
    ],
    durationMs: 0,
  },);
}

/**
 * Persist one per-use non-programming ToS acknowledgement and audit it.
 * An explicit `false` revokes that exact use. Before writing, the profile's
 * legacy binary entry is rewritten into explicit composite entries at the
 * shipped matrix version (save-time rewrite), so a revoked legacy grant
 * cannot resurrect through the read-time fallback. Unknown profiles/uses and
 * acks for `allowed`/`denied` uses are refused before anything is written.
 * @param db - database handle
 * @param input - profile, use class and whether the admin acknowledged
 * @returns {Promise<void>}
 * @throws {Error} When the profile/use is unknown or the verdict is not `unknown`.
 */
export async function saveNonprogrammingTosAck(
  db: Kysely<DB>,
  input: { profile: string; use: TosUseClass; acknowledged: boolean },
): Promise<void> {
  validateNonprogrammingAck(input.profile, input.use,);
  const viewProfile = harnessAdminSettings.get().profiles.find((p,) => p.name === input.profile);
  const rewritten = rewriteLegacyAck(harnessAdminSettings.getNonprogrammingAcks(), input.profile, TOS_MATRIX_VERSION,);
  rewritten[perUseAckKey({ matrixVersion: TOS_MATRIX_VERSION, profile: input.profile, use: input.use, },)] =
    input.acknowledged;

  await persistNonprogrammingAcks(db, rewritten,);
  await auditNonprogrammingAck(db, {
    profile: input.profile,
    flavor: viewProfile?.flavor ?? "unknown",
    use: input.use,
    acknowledged: input.acknowledged,
  },);
}

/**
 * Persist a batch of non-programming acks. Keys are either composite
 * `<matrixVersion>:<profile>:<use>` entries or a legacy bare profile name
 * (expanded to the five documented uses). Every entry is validated UP FRONT
 * so a refused batch writes nothing; then each use saves with its own audit
 * row.
 * @param db - database handle
 * @param acks - ack key -> acknowledged
 * @returns {Promise<void>}
 * @throws {Error} When a key is for another matrix version, or a profile/use
 * is unknown, or a value is not boolean.
 */
export async function saveNonprogrammingTosAcks(
  db: Kysely<DB>,
  acks: Record<string, boolean>,
): Promise<void> {
  assertNoCredentialMaterial(acks,);
  const writes: Array<{ profile: string; use: TosUseClass; acknowledged: boolean }> = [];
  for (const [key, acknowledged,] of Object.entries(acks,)) {
    if (typeof acknowledged !== "boolean") {
      throw new Error(`harness.acp.nonprogramming_tos_acknowledgements["${key}"]: expected boolean`,);
    }

    const parsed = parsePerUseAckKey(key,);
    if (parsed === null) {
      for (const use of LEGACY_NONPROGRAMMING_USES) { writes.push({ profile: key, use, acknowledged, },); }
      continue;
    }

    if (parsed.matrixVersion !== TOS_MATRIX_VERSION) {
      throw new Error(
        `harness.acp.nonprogramming_tos_acknowledgements: key "${key}" is for matrix version ${parsed.matrixVersion}, current is ${TOS_MATRIX_VERSION}`,
      );
    }

    writes.push({ profile: parsed.profile, use: parsed.use, acknowledged, },);
  }

  for (const write of writes) { validateNonprogrammingAck(write.profile, write.use,); }
  for (const write of writes) { await saveNonprogrammingTosAck(db, write,); }
}

// Credential/ack guards live in ./admin-settings-validation.ts.

/** File-layer harness transcripts config (roots are file-only). */
let transcriptsFileConfig: {
  enabled: boolean;
  maxBytes: number;
  maxTurns: number;
  redaction: { mode: "strict"; redactSecrets: boolean; redactAbsoluteHomePaths: boolean };
  sources: Array<{ kind: string; enabled: boolean; roots: string[] }>;
} | undefined;

/** Seed transcript settings from loaded file config (server boot). */
export function initHarnessTranscriptsSettings(cfg: typeof transcriptsFileConfig,): void {
  transcriptsFileConfig = cfg ? structuredClone(cfg,) : undefined;
}

/** Read the file-layer transcripts config (undefined = disabled/absent). */
export function getHarnessTranscriptsSettings(): typeof transcriptsFileConfig {
  return transcriptsFileConfig;
}

/** Reset transcript settings (dev/test). */
export function resetHarnessTranscriptsSettings(): void {
  transcriptsFileConfig = undefined;
}
