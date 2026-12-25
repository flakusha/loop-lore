// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * provider-tos-matrix.ts — per-flavor provider ToS applicability.
 *
 * One row per (harness flavor, entitlement): every use class carries a
 * verdict plus provenance (confidence, source, dates). `provider-tos.ts`
 * resolves an entitlement against this table and DERIVES the legacy
 * `TosRestriction` from it, so the binary restriction is never stored twice.
 * Static, in code — never config, never DB; code review is the provenance
 * gate.
 */
import type { HarnessFlavor, } from "../../config/schema/harness";
import { TOS_USE_CLASSES, type TosUseClass, } from "../../generation/routing/task-signal";

/** Entitlement axis: how the credential was provisioned, not which model. */
export const TOS_ENTITLEMENTS = ["api", "subscription", "local", "unknown",] as const;

/** One entitlement: `api`, `subscription`, `local`, or unprovable `unknown`. */
export type TosEntitlement = (typeof TOS_ENTITLEMENTS)[number];

/** Per-use verdict. `denied` is never ackable; `unknown` is the only ackable state. */
export type TosVerdict = "allowed" | "denied" | "unknown";

/** How firmly a classification is backed. */
export type TosConfidence = "explicit-official" | "inferred" | "community-report";

/** Where a classification came from. */
export type TosSourceKind = "official-terms" | "official-help" | "community" | "repo-inference";

/** Evidence attached to one verdict. */
export interface TosProvenance {
  confidence: TosConfidence;
  sourceKind: TosSourceKind;
  /** Official/community URL the verdict rests on, when one is known. */
  sourceUrl?: string;
  /** ISO date this classification was last checked. */
  checkedAt: string;
  /** ISO date the cited terms version took effect, when known. */
  effectiveFrom?: string;
  /** Locale key (`harness.tos.note.*`) of the human-readable note. */
  noteKey?: string;
}

/** One use-class verdict plus how (if at all) an admin may opt in. */
export interface UseApplicability extends TosProvenance {
  verdict: TosVerdict;
  /** `admin-ack` only for `unknown`; `allowed` and `denied` are always `none`. */
  optIn: "none" | "admin-ack";
}

/** Delivery-channel verdicts. Denied channels are invariants, never ackable. */
export interface TosChannelVerdicts {
  ownHarness: TosVerdict;
  thirdPartyClient: TosVerdict;
  rawProxy: TosVerdict;
  poolingAcrossUsers: TosVerdict;
}

/** Prompt data-use metadata for one row. */
export interface TosDataUse {
  promptTraining: "prohibited" | "permitted" | "unknown";
  retention?: string;
  provenance: TosProvenance;
}

/** One flavor x entitlement classification. */
export interface ProviderTosApplicability {
  entitlement: TosEntitlement;
  matrixVersion: number;
  uses: Record<TosUseClass, UseApplicability>;
  channels: TosChannelVerdicts;
  dataUse: TosDataUse;
}

/** Bump on any material matrix change; ack keys embed it, so a bump invalidates acks. */
export const TOS_MATRIX_VERSION = 1;

/** Legacy non-programming restriction, derived from a row (never stored). */
export const TOS_RESTRICTIONS = ["unrestricted-api", "coding-plan-restricted", "local",] as const;

/** One entitlement restriction: unrestricted API, coding-plan restricted, or local. */
export type TosRestriction = (typeof TOS_RESTRICTIONS)[number];

/** Date the shipped classifications were checked. */
const CHECKED_AT = "2026-12-21";

function provenance(noteKey: string, overrides: Partial<TosProvenance> = {},): TosProvenance {
  return { confidence: "inferred", sourceKind: "repo-inference", checkedAt: CHECKED_AT, noteKey, ...overrides, };
}

function use(verdict: TosVerdict, prov: TosProvenance,): UseApplicability {
  return { ...prov, verdict, optIn: verdict === "unknown" ? "admin-ack" : "none", };
}

function uses(resolve: (useClass: TosUseClass,) => UseApplicability,): Record<TosUseClass, UseApplicability> {
  return {
    coding: resolve("coding",),
    chat: resolve("chat",),
    roleplay: resolve("roleplay",),
    assistant: resolve("assistant",),
    "image-generation": resolve("image-generation",),
    "agentic-tool-use": resolve("agentic-tool-use",),
    "background-aux": resolve("background-aux",),
  };
}

function openRow(entitlement: TosEntitlement, prov: TosProvenance,): ProviderTosApplicability {
  return {
    entitlement,
    matrixVersion: TOS_MATRIX_VERSION,
    uses: uses(() => use("allowed", prov,)),
    channels: {
      ownHarness: "allowed",
      thirdPartyClient: "allowed",
      rawProxy: "allowed",
      poolingAcrossUsers: "unknown",
    },
    dataUse: { promptTraining: "unknown", provenance: prov, },
  };
}

function restrictedRow(
  entitlement: TosEntitlement,
  prov: TosProvenance,
  nonCoding: { verdict: "unknown" | "denied"; effectiveFrom?: string } = { verdict: "unknown", },
): ProviderTosApplicability {
  const nonCodingProv = nonCoding.effectiveFrom ? { ...prov, effectiveFrom: nonCoding.effectiveFrom, } : prov;
  return {
    entitlement,
    matrixVersion: TOS_MATRIX_VERSION,
    uses: uses((useClass,) =>
      useClass === "coding" || useClass === "agentic-tool-use"
        ? use("allowed", prov,)
        : use(nonCoding.verdict, nonCodingProv,)
    ),
    channels: { ownHarness: "allowed", thirdPartyClient: "unknown", rawProxy: "denied", poolingAcrossUsers: "denied", },
    dataUse: { promptTraining: "unknown", provenance: prov, },
  };
}

/** Row for a flavor with no matrix entry: fail closed, never auto-allowed. */
export const UNKNOWN_FLAVOR_APPLICABILITY: ProviderTosApplicability = restrictedRow("unknown", {
  confidence: "inferred",
  sourceKind: "repo-inference",
  checkedAt: CHECKED_AT,
},);

/** Per-flavor inputs the applicability table cannot infer from ToS metadata. */
export interface ProviderTosPolicy {
  /** Flavors whose unproven auth mode has always mirrored a subscription entitlement. */
  restrictedDefault: readonly HarnessFlavor[];
  /** Flavors whose consumer entitlement is dead, with the ISO date it ended. */
  deadConsumerEffectiveFrom?: Partial<Record<HarnessFlavor, string>>;
  /** Verified upstream doc URL per flavor, when one exists. */
  sourceUrls?: Partial<Record<HarnessFlavor, string>>;
}

/** Four entitlement rows for one flavor. */
function rowsFor(
  flavor: HarnessFlavor,
  metadata: Record<HarnessFlavor, { noteKey: string }>,
  policy: ProviderTosPolicy,
): Record<TosEntitlement, ProviderTosApplicability> {
  const sourceUrl = policy.sourceUrls?.[flavor];
  const prov = provenance(metadata[flavor].noteKey, sourceUrl ? { sourceKind: "official-help", sourceUrl, } : {},);
  const deadDate = policy.deadConsumerEffectiveFrom?.[flavor];
  return {
    api: openRow("api", prov,),
    subscription: deadDate
      ? restrictedRow("subscription", prov, { verdict: "denied", effectiveFrom: deadDate, },)
      : restrictedRow("subscription", prov,),
    local: openRow("local", prov,),
    unknown: policy.restrictedDefault.includes(flavor,) ? restrictedRow("unknown", prov,) : openRow("unknown", prov,),
  };
}

/**
 * Build the flavor x entitlement applicability table from the per-flavor ToS
 * metadata and the policy seeds.
 * @param metadata - per-flavor ToS metadata (only the locale note key is read)
 * @param policy - restricted-default, dead-consumer and source-URL seeds
 * @returns every flavor's four entitlement rows
 */
export function buildProviderTosApplicability(
  metadata: Record<HarnessFlavor, { noteKey: string }>,
  policy: ProviderTosPolicy,
): Record<HarnessFlavor, Record<TosEntitlement, ProviderTosApplicability>> {
  return {
    omp: rowsFor("omp", metadata, policy,),
    opencode: rowsFor("opencode", metadata, policy,),
    codex: rowsFor("codex", metadata, policy,),
    "claude-code": rowsFor("claude-code", metadata, policy,),
    hermes: rowsFor("hermes", metadata, policy,),
    openclaw: rowsFor("openclaw", metadata, policy,),
    antigravity: rowsFor("antigravity", metadata, policy,),
    "gemini-cli": rowsFor("gemini-cli", metadata, policy,),
    cline: rowsFor("cline", metadata, policy,),
    cursor: rowsFor("cursor", metadata, policy,),
    goose: rowsFor("goose", metadata, policy,),
    kiro: rowsFor("kiro", metadata, policy,),
  };
}

/**
 * Derive the legacy non-programming restriction from one row: `local` for a
 * local entitlement, `unrestricted-api` when every use is allowed, else
 * `coding-plan-restricted`.
 * @param app - one flavor x entitlement row
 * @returns the legacy restriction value
 */
export function deriveTosRestriction(app: ProviderTosApplicability,): TosRestriction {
  if (app.entitlement === "local") { return "local"; }
  return TOS_USE_CLASSES.every((useClass,) => app.uses[useClass].verdict === "allowed")
    ? "unrestricted-api"
    : "coding-plan-restricted";
}
