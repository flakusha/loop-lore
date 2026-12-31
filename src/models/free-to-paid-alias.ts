// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 380

/**
 * Free→paid alias admission. Pure: no I/O, no clock, no prompt text, no
 * credentials. Verdicts never rewrite grade rows; dispatch must call
 * {@link admitAliasDispatch} before sending a paid candidate.
 *
 * Approval and audit live in `system_config` (no new table): each listed key
 * holds one `AliasEntry` JSON value and the row description is the audit
 * trail. A malformed row is skipped, never an implicit alias.
 */

import type { Kysely, Transaction, } from "kysely";
import type { DB, } from "../db/schema";
import { jsonStringifyOr, safeJsonParse, safeJsonStringify, } from "../utils";
import { parseExpiryMs, } from "../utils/date";

/** Caller-visible identity. A raw `provider|model` string is not a full key. */
export interface ModelIdentity {
  provider: string;
  model: string;
  flavor: string;
  profile: string;
}

/** Cost from the live catalog, never inferred from an id's spelling. */
export type CostClass = "free" | "paid" | "unknown";
/** Freshness of the vendor observation that justified an alias. */
export type FreeFreshness = "fresh" | "stale" | "unknown";
export type OptIn = "opted-in" | "not-opted-in";
export type TosAck = "acknowledged" | "unacknowledged";
/** Paid aliases never inherit the retired free id's grade history. */
export type GradeInheritance = "fresh-grades";

// TODO(operator, 2026-12-05): design free→nonfree promotion/migration with its
// own provenance and opt-in; no grade history is carried across today.
export type SpendCap =
  | { kind: "bounded"; limitUsd: number; spentUsd: number }
  | { kind: "missing" };

// TODO(operator, 2026-12-05): unify acknowledgement only after e2e confirmation.
/** One listed alias. All gates are typed values; absent gates fail closed. */
export interface AliasEntry {
  from: ModelIdentity;
  to: ModelIdentity;
  /** Cost class of `to` from the live catalog. */
  targetCost: CostClass;
  /** Vendor evidence URL; deliberately never copied into a verdict. */
  evidenceUrl: string;
  /** ISO time the vendor evidence was observed. */
  observedAt: string;
  optIn: OptIn;
  tosAck: TosAck;
  cap: SpendCap;
}

export interface AliasRegistry {
  resolve(from: ModelIdentity,): AliasEntry | null;
}

export type AliasDenyReason =
  | "invalid-identity"
  | "unlisted-paid-fallback"
  | "unlisted-fallback"
  | "free-source-stale"
  | "opt-in-missing"
  | "cap-missing"
  | "cap-exhausted"
  | "tos-unacknowledged"
  | "target-cost-unknown";

export interface AliasAdmissionInput {
  /** Id the free route originally selected. */
  requested: ModelIdentity;
  /** Id dispatch would actually call; equal to `requested` means no alias. */
  candidate: ModelIdentity;
  /** Live cost class of `candidate`. */
  candidateCost: CostClass;
  /** Injected clock (ISO); an absent clock fails closed for aliases. */
  now?: string;
  /** Evidence TTL in ms; defaults to 30 days. */
  freshnessMs?: number;
}

export type AliasAdmissionVerdict =
  | { admitted: true; candidate: ModelIdentity; identityKey: string; inheritance: GradeInheritance }
  | { admitted: false; reason: AliasDenyReason };

const SAFE_FIELD = /^[A-Za-z0-9._:/@-]{1,128}$/;
const UNSAFE_FIELD = /(?:^|[-_])sk-|secret|api[_-]?key|authorization|bearer/i;
const EVIDENCE_URL = /^https:\/\/[^\s]{1,512}$/;
const DEFAULT_FRESHNESS_MS = 30 * 24 * 60 * 60 * 1000;
/** system_config key prefix for opt-in alias approvals (no new table). */
export const ALIAS_CONFIG_PREFIX = "model_alias.";

/**
 * Stable key over the full identity tuple, not just `provider|model`.
 * @param id - one model identity
 * @returns a canonical, order-stable key
 * @throws {Error} when the identity cannot be serialized
 */
export function identityKey(id: ModelIdentity,): string {
  const result = safeJsonStringify([id.provider, id.model, id.flavor, id.profile,],);
  if (!result.ok) { throw new Error("alias identity key serialization failed",); }
  return result.value;
}

function identityOk(value: unknown,): value is ModelIdentity {
  if (value === null || typeof value !== "object") { return false; }
  const fields = value as Record<string, unknown>;
  return ["provider", "model", "flavor", "profile",].every((key,) => {
    const field = fields[key];
    return typeof field === "string" && SAFE_FIELD.test(field,) && !UNSAFE_FIELD.test(field,);
  },);
}

/**
 * Freshness of one vendor observation at an injected clock.
 * @param entry - alias carrying the observation timestamp
 * @param now - injected ISO clock
 * @param freshnessMs - evidence TTL (30 days by default)
 * @returns fresh, stale or unknown
 */
export function aliasFreshness(
  entry: Pick<AliasEntry, "observedAt">,
  now: string,
  freshnessMs = DEFAULT_FRESHNESS_MS,
): FreeFreshness {
  const observed = parseExpiryMs(entry.observedAt,) ?? Number.NaN;
  const current = parseExpiryMs(now,) ?? Number.NaN;
  if (!Number.isFinite(observed,) || !Number.isFinite(current,) || observed > current) { return "unknown"; }
  return current - observed <= freshnessMs ? "fresh" : "stale";
}

/**
 * system_config key for one approval; value = entry JSON, description = audit.
 * @param from - retired free identity that may be aliased
 * @returns the config key holding that approval
 */
export function aliasConfigKey(from: ModelIdentity,): string {
  return `${ALIAS_CONFIG_PREFIX}${from.provider}.${from.model}.${from.flavor}.${from.profile}`;
}

/**
 * Audit text for the approval row description column.
 * @param approvedBy - operator identity
 * @param approvedAt - ISO approval time
 * @returns audit text stored beside the approval value
 */
export function aliasAuditText(approvedBy: string, approvedAt: string,): string {
  return `alias-approved:${approvedBy}:${approvedAt}`;
}

/**
 * Parse system_config approval rows into listed aliases. Malformed rows are
 * skipped so a bad approval never becomes an implicit alias.
 * @param rows - key/value rows from system_config
 * @returns only well-formed listed aliases
 */
export function parseAliasConfigRows(
  rows: readonly { key: string; value: string }[],
): AliasEntry[] {
  const entries: AliasEntry[] = [];
  for (const row of rows) {
    if (!row.key.startsWith(ALIAS_CONFIG_PREFIX,)) { continue; }
    const parsed = safeJsonParse<Partial<AliasEntry>>(row.value,);
    if (!parsed.ok) { continue; }
    const value = parsed.value;
    if (
      !value || typeof value !== "object" ||
      !identityOk(value.from,) || !identityOk(value.to,) ||
      typeof value.evidenceUrl !== "string" || !EVIDENCE_URL.test(value.evidenceUrl,) ||
      typeof value.observedAt !== "string" || parseExpiryMs(value.observedAt,) === null
    ) { continue; }

    entries.push(value as AliasEntry,);
  }

  return entries;
}

function deny(reason: AliasDenyReason,): AliasAdmissionVerdict {
  return { admitted: false, reason, };
}

/**
 * Build a lookup over listed aliases.
 * @param entries - explicit alias rows; duplicate source keys fail closed
 * @throws {Error} when two entries share one source identity
 */
export function createAliasRegistry(entries: readonly AliasEntry[],): AliasRegistry {
  const bySource = new Map<string, AliasEntry>();
  for (const entry of entries) {
    const key = identityKey(entry.from,);
    if (bySource.has(key,)) { throw new Error("Duplicate alias source identity",); }
    bySource.set(key, entry,);
  }

  return {
    resolve(from,) {
      return bySource.get(identityKey(from,),) ?? null;
    },
  };
}

/**
 * Admit one candidate dispatch. Same-id calls keep today's behavior; any
 * different id must be a listed alias with fresh free evidence, opt-in, a
 * positive remaining cap and an acknowledged ToS.
 * @param registry - listed aliases
 * @param input - requested id, actual candidate and its live cost class
 * @returns the admitted candidate and grade-inheritance policy, or a reason
 */
export function admitAliasDispatch(
  registry: AliasRegistry,
  input: AliasAdmissionInput,
): AliasAdmissionVerdict {
  if (!identityOk(input.requested,) || !identityOk(input.candidate,)) {
    return deny("invalid-identity",);
  }

  if (identityKey(input.candidate,) === identityKey(input.requested,)) {
    return {
      admitted: true,
      candidate: input.candidate,
      identityKey: identityKey(input.candidate,),
      inheritance: "fresh-grades",
    };
  }

  const entry = registry.resolve(input.requested,);
  if (!entry || identityKey(entry.to,) !== identityKey(input.candidate,)) {
    return deny(input.candidateCost === "paid" ? "unlisted-paid-fallback" : "unlisted-fallback",);
  }

  if (
    !EVIDENCE_URL.test(entry.evidenceUrl,) ||
    aliasFreshness(entry, input.now ?? "", input.freshnessMs,) !== "fresh"
  ) {
    return deny("free-source-stale",);
  }

  if (entry.optIn !== "opted-in") { return deny("opt-in-missing",); }
  if (entry.tosAck !== "acknowledged") { return deny("tos-unacknowledged",); }
  if (entry.cap.kind !== "bounded" || !Number.isFinite(entry.cap.limitUsd,)) {
    return deny("cap-missing",);
  }

  if (
    entry.cap.limitUsd <= 0 || !Number.isFinite(entry.cap.spentUsd,) ||
    entry.cap.spentUsd >= entry.cap.limitUsd
  ) {
    return deny("cap-exhausted",);
  }

  if (entry.targetCost !== "paid" || input.candidateCost !== "paid") {
    return deny("target-cost-unknown",);
  }

  return {
    admitted: true,
    candidate: entry.to,
    identityKey: identityKey(entry.to,),
    inheritance: "fresh-grades",
  };
}

/** Default evidence freshness window for alias approvals. */
// ponytail: fixed window; add an admin knob if operators need to tune it.
export const ALIAS_EVIDENCE_TTL_MS = 180 * 24 * 60 * 60 * 1000;
/** system_config key holding the approved alias entry list (JSON array). */
export const ALIAS_APPROVALS_KEY = "model_alias_approvals";
/** system_config key holding the append-bounded approval audit trail. */
export const ALIAS_AUDIT_KEY = "model_alias_audit";

const MAX_AUDIT_ROWS = 100;

/**
 * Validate one stored approval row. Malformed rows are dropped, never an
 * implicit alias.
 * @param raw - untrusted stored value
 * @returns the alias entry or null when the row is malformed
 */
function parseAliasEntry(raw: unknown,): AliasEntry | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw,)) { return null; }
  const value = raw as Record<string, unknown>;
  if (!identityOk(value.from,) || !identityOk(value.to,)) { return null; }
  if (typeof value.evidenceUrl !== "string" || !EVIDENCE_URL.test(value.evidenceUrl,)) {
    return null;
  }

  if (typeof value.observedAt !== "string" || parseExpiryMs(value.observedAt,) === null) {
    return null;
  }

  if (value.targetCost !== "paid" || value.optIn !== "opted-in" || value.tosAck !== "acknowledged") {
    return null;
  }

  const cap = value.cap;
  if (cap === null || typeof cap !== "object" || Array.isArray(cap,)) { return null; }
  const budget = cap as Record<string, unknown>;
  if (
    budget.kind !== "bounded" ||
    typeof budget.limitUsd !== "number" || !Number.isFinite(budget.limitUsd,) ||
    typeof budget.spentUsd !== "number" || !Number.isFinite(budget.spentUsd,)
  ) {
    return null;
  }

  return {
    from: value.from as ModelIdentity,
    to: value.to as ModelIdentity,
    targetCost: "paid",
    evidenceUrl: value.evidenceUrl,
    observedAt: value.observedAt,
    optIn: "opted-in",
    tosAck: "acknowledged",
    cap: { kind: "bounded", limitUsd: budget.limitUsd, spentUsd: budget.spentUsd, },
  };
}

async function readConfigRows(
  db: Kysely<DB> | Transaction<DB>,
  key: string,
): Promise<unknown> {
  const row = await db.selectFrom("system_config",).select("value",)
    .where("key", "=", key,).executeTakeFirst();

  if (!row) { return null; }
  const parsed = safeJsonParse<unknown>(row.value,);
  return parsed.ok ? parsed.value : null;
}

async function writeConfigRows(
  db: Kysely<DB> | Transaction<DB>,
  key: string,
  value: unknown,
  description: string,
): Promise<void> {
  const encoded = jsonStringifyOr(value,);
  await db
    .insertInto("system_config",)
    .values({ key, value: encoded, description, },)
    .onConflict((oc,) =>
      oc.column("key",).doUpdateSet({
        value: encoded,
        description,
        updated_at: new Date().toISOString(),
      },)
    )
    .execute();
}

/** Load the approved alias registry. Malformed or duplicate rows fail closed. */
export async function loadAliasRegistry(db: Kysely<DB>,): Promise<AliasRegistry> {
  const stored = await readConfigRows(db, ALIAS_APPROVALS_KEY,);
  if (!Array.isArray(stored,)) { return createAliasRegistry([],); }
  const entries: AliasEntry[] = [];
  for (const raw of stored) {
    const entry = parseAliasEntry(raw,);
    if (entry) { entries.push(entry,); }
  }

  try {
    return createAliasRegistry(entries,);
  } catch {
    return createAliasRegistry([],);
  }
}

/** Read the append-bounded approval audit trail. */
export async function loadAliasAudit(db: Kysely<DB>,): Promise<unknown[]> {
  const stored = await readConfigRows(db, ALIAS_AUDIT_KEY,);
  return Array.isArray(stored,) ? stored : [];
}

/**
 * Persist one admin-approved alias and append an audit record atomically.
 * @param db - Kysely handle
 * @param options - the approved entry, optional clock and approver label
 * @throws {Error} when the entry or approval clock is invalid
 */
export async function approveAlias(
  db: Kysely<DB>,
  options: { entry: AliasEntry; now?: string; approvedBy?: string },
): Promise<void> {
  const entry = parseAliasEntry(options.entry,);
  if (!entry) { throw new Error("Invalid alias approval",); }
  const now = options.now ?? new Date().toISOString();
  if (!Number.isFinite(parseExpiryMs(now,),)) { throw new Error("Invalid approval clock",); }
  const fromKey = identityKey(entry.from,);

  await db.transaction().execute(async (trx,) => {
    const stored = await readConfigRows(trx, ALIAS_APPROVALS_KEY,);
    const entries: AliasEntry[] = [];
    if (Array.isArray(stored,)) {
      for (const raw of stored) {
        const prior = parseAliasEntry(raw,);
        if (prior && identityKey(prior.from,) !== fromKey) { entries.push(prior,); }
      }
    }

    entries.push(entry,);
    await writeConfigRows(trx, ALIAS_APPROVALS_KEY, entries, "Approved free-to-paid model aliases",);

    const previous = await readConfigRows(trx, ALIAS_AUDIT_KEY,);
    const audit = Array.isArray(previous,) ? previous.slice(-(MAX_AUDIT_ROWS - 1),) : [];
    audit.push({
      identity_key: fromKey,
      target_key: identityKey(entry.to,),
      observed_at: entry.observedAt,
      approved_at: now,
      approved_by: options.approvedBy ?? "admin",
    },);

    await writeConfigRows(trx, ALIAS_AUDIT_KEY, audit, "Free-to-paid alias approval audit",);
  },);
}
