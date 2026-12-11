// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * repo-access/grants.ts — capability grants for the RSI repo-access tier
 * (epic-harness-rsi-repo-access, "Capability grants" + amendment A2/A4).
 *
 * `internal-service` holds its capabilities as GRANTS — there is no
 * escalation flow for it and no auto-approve. Defaults per principal kind
 * (epic-verbatim):
 *  - `internal-service`: ALL capabilities;
 *  - `user` / `user-worktree`: NONE of repo:* (non-goal: no repo write for
 *    end users);
 *  - `external-agent`: `worktree:spawn` + `check:run` by default (their
 *    worktrees live inside the repo root, so repo READ is structural).
 *
 * Fail-closed composition: an explicit grant list is narrowed through
 * {@link toRepoCapability} and INTERSECTED with the kind's defaults, so a
 * stale/typed-in grant list can never exceed what the principal's kind may
 * hold, and unknown strings are dropped rather than guessed.
 *
 * Spawn-time grant lists are persisted on `chat_branches.capability_grants`
 * (amendment A4). Reads narrow the stored list through this same composition;
 * this is distinct from `user_worktree_grants` (migration 028).
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { type PrincipalKind, type PrincipalKindLiteral, } from "../../../middleware/principal-kind";
import { safeJsonParse, safeJsonStringify, } from "../../../utils";
import {
  type RepoCapability,
  toRepoCapability,
} from "./capabilities";

/** Default capability grants per principal kind (epic-verbatim table). */
export const DEFAULT_KIND_GRANTS: Record<PrincipalKindLiteral, readonly RepoCapability[]> = {
  "internal-service": [
    "repo:write",
    "worktree:spawn",
    "check:run",
    "commit:signed",
    "finalize:merge",
    "ticket:ops",
  ],
  "user": [],
  "user-worktree": [],
  "external-agent": ["worktree:spawn", "check:run",],
};

/** Inputs for {@link resolveRepoGrants}. */
export interface ResolveRepoGrantsInput {
  /** The principal's server-resolved kind. */
  kind: PrincipalKind;
  /**
   * Explicit grant names (future: the spawn-time grants persisted on the
   * chat branch). Unknown names are dropped; the result never exceeds the
   * kind defaults. Omitted = the kind defaults apply as-is.
   */
  granted?: readonly string[];
}

/**
 * Resolve the capability set one principal kind holds.
 * @param input - the kind plus optional explicit grant names
 * @returns the granted capability set: the kind defaults when no list is
 *   given; otherwise the INTERSECTION of the narrowed grant list with the
 *   kind defaults (an explicit list means exactly those, never more)
 */
export function resolveRepoGrants(input: ResolveRepoGrantsInput,): ReadonlySet<RepoCapability> {
  // The brand is compile-time only — the runtime value is one of the four
  // vocabulary literals — so widening to the literal union is lossless and
  // keeps the lookup total (every kind has a row).
  const kind: PrincipalKindLiteral = input.kind;
  const kindDefaults = DEFAULT_KIND_GRANTS[kind];

  if (input.granted === undefined) {
    return new Set<RepoCapability>(kindDefaults,);
  }

  const allowed = new Set<RepoCapability>(kindDefaults,);
  const grants = new Set<RepoCapability>();
  for (const raw of input.granted) {
    const cap = toRepoCapability(raw,);
    if (cap !== null && allowed.has(cap,)) {
      grants.add(cap,);
    }
  }

  return grants;
}

/**
 * Whether a grant set covers one required capability.
 * @param grants - the resolved grant set
 * @param required - the capability the op demands
 * @returns true when the set holds the capability
 */
export function holdsCapability(grants: ReadonlySet<RepoCapability>, required: RepoCapability,): boolean {
  return grants.has(required,);
}

/** Database handle plus the chat branch a spawn-time grant list belongs to. */
export interface ChatBranchGrantsInput {
  database: Kysely<DB>;
  branchId: string;
}

/** Inputs for {@link saveChatBranchGrants}. */
export interface SaveChatBranchGrantsInput extends ChatBranchGrantsInput {
  granted: readonly string[];
}

/**
 * Persist the grant list exactly as authored at spawn time; narrowing is a
 * read-time decision, so a stale row can never widen a principal's kind.
 * @param input - the owning chat branch and the raw grant names
 * @throws {Error} when the database update fails
 */
export async function saveChatBranchGrants(input: SaveChatBranchGrantsInput,): Promise<void> {
  const serialized = safeJsonStringify(input.granted,);
  await input.database.updateTable("chat_branches",).set({
    capability_grants: serialized.ok ? serialized.value : "[]",
  },).where("id", "=", input.branchId,).execute();
}

/**
 * Read a stored grant list, dropping non-string entries. A missing row or
 * column means "no explicit grants", never "all grants".
 * @param input - the owning chat branch
 * @returns the raw names, or null when none were persisted
 * @throws {Error} when the database read fails
 */
export async function loadChatBranchGrants(
  input: ChatBranchGrantsInput,
): Promise<readonly string[] | null> {
  const row = await input.database
    .selectFrom("chat_branches",)
    .select("capability_grants",)
    .where("id", "=", input.branchId,)
    .executeTakeFirst();

  if (row === undefined || row.capability_grants === null) { return null; }
  const parsed = safeJsonParse<unknown>(row.capability_grants,);
  if (!parsed.ok || !Array.isArray(parsed.value,)) { return null; }

  return parsed.value.filter((entry,): entry is string => typeof entry === "string");
}

/** Inputs for {@link resolveChatBranchGrants}. */
export interface ResolveChatBranchGrantsInput extends ChatBranchGrantsInput {
  kind: PrincipalKind;
  granted?: readonly string[];
}

/**
 * Resolve a branch's persisted grants against the principal kind. An explicit
 * list wins; otherwise the stored list is narrowed and intersected here.
 * @param input - branch, server-resolved kind, optional explicit names
 * @returns the fail-closed capability set
 * @throws {Error} when the database read fails
 */
export async function resolveChatBranchGrants(
  input: ResolveChatBranchGrantsInput,
): Promise<ReadonlySet<RepoCapability>> {
  const stored = input.granted === undefined
    ? await loadChatBranchGrants({ database: input.database, branchId: input.branchId, },)
    : null;

  return resolveRepoGrants({
    kind: input.kind,
    ...(input.granted !== undefined
      ? { granted: input.granted, }
      : stored !== null
      ? { granted: stored, }
      : {}),
  },);
}
