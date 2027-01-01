// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * instance_projects enrolment lifecycle (D-5, moved from
 * project-service.ts): enrol, heartbeat, list, revoke and orphan prune.
 */
import { type ExpressionBuilder, type Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { safeJsonStringify, } from "../utils";
import { parseExpiryMs, toDate, } from "../utils/date";
import { type InstanceProject, toInstanceProject, } from "./instance-rows";

// ── instance_projects enrolment (D-5) ─────────────────────────────────────

/** Heartbeat age past which an enrolment reads stale at list time. */
export const INSTANCE_PROJECT_STALE_MS = 300_000;

/**
 * Heartbeat age past which a credential-NULL enrolment is pruned as an
 * orphan at gossip poll end: 7 days, far past the 300 s stale window.
 * Orphan cleanup only -- revocation of live senders stays with the
 * gossip sweep, which cannot reach rows under a dead instanceId (they
 * never appear in a complete advertisement). Credential-bound rows
 * are never pruned.
 */
export const INSTANCE_PROJECT_PRUNE_AFTER_MS = 604_800_000;

/** Enrolment row plus read-time staleness (age > INSTANCE_PROJECT_STALE_MS). */
export interface InstanceProjectListEntry extends InstanceProject {
  stale: boolean;
}

/**
 * Caller credential for enrolment lifecycle binding (D-5 hardening):
 * `credentialId` is the caller's server-resolved token row id (`null` for
 * JWT admin / internal-service, which carry no token credential);
 * `bypassCredentialBinding` is true for admin/internal-service callers,
 * which may enrol over, heartbeat and revoke any row and rebind it to
 * their (null) credential. Omitting the caller preserves the legacy
 * unbound behaviour (binds NULL, touches any row) for internal callers.
 */
export interface InstanceProjectCaller {
  credentialId: string | null;
  bypassCredentialBinding?: boolean;
}

/** Thrown by enrol when a non-bypass caller hits a row owned by another credential. */
export class InstanceProjectCredentialConflictError extends Error {}

/**
 * Lifecycle guard for a non-bypass caller: the row is unbound (NULL) or
 * bound to the caller's credential. Parenthesized via `eb.or` — a raw
 * `and ... or ...` fragment would escape the instance/project filters.
 */
function credentialBindable(
  eb: ExpressionBuilder<DB, "instance_projects">,
  credentialId: string | null,
): ReturnType<typeof eb.or> | ReturnType<typeof eb> {
  return credentialId === null
    ? eb("credential_id", "is", null,)
    : eb.or([eb("credential_id", "is", null,), eb("credential_id", "=", credentialId,),],);
}

/**
 * Announce/enrol an instance on a project: upserts the row, refreshing
 * `caps` and `last_heartbeat_at`. The project row must already exist
 * (FK) — enrol never auto-registers a project. A non-bypass caller binds
 * the row to its credential and conflicts (typed error -> route 409) over
 * a row bound to another credential; a bypass caller rebinds any row.
 * With `preserveCredentialBinding`, inserts bind credential NULL and the
 * conflict update touches ONLY caps + heartbeat (the gossip-ingest shape):
 * a concurrent credential enrolment landing mid-announce is never rebound
 * to NULL. Callers validate instanceId/caps via
 * {@link instanceIdError}/{@link instanceCapsError} before opting in.
 */
export async function enrolInstanceProject(
  database: Kysely<DB>,
  input: {
    instanceId: string;
    projectId: string;
    caps?: string[];
    caller?: InstanceProjectCaller;
    preserveCredentialBinding?: boolean;
  },
): Promise<InstanceProject> {
  const now = new Date().toISOString();
  const capsResult = safeJsonStringify(input.caps ?? [],);
  if (!capsResult.ok) { throw new Error("caps must be JSON-serializable",); }
  const caps = capsResult.value;
  const caller: InstanceProjectCaller = input.caller ?? { credentialId: null, bypassCredentialBinding: true, };
  const credentialId = caller.credentialId ?? null;
  const selectRow = async (): Promise<
    | { instance_id: string; project_id: string; caps: string; last_heartbeat_at: string; credential_id: string | null }
    | undefined
  > =>
    database
      .selectFrom("instance_projects",)
      .selectAll()
      .where("instance_id", "=", input.instanceId,)
      .where("project_id", "=", input.projectId,)
      .executeTakeFirst();

  if (input.preserveCredentialBinding) {
    // Credential-preserving upsert (gossip-ingest shape): insert binds
    // NULL; conflict updates caps + heartbeat only, never credential_id.
    await database
      .insertInto("instance_projects",)
      .values({
        instance_id: input.instanceId,
        project_id: input.projectId,
        caps,
        last_heartbeat_at: now,
        credential_id: null,
      },)
      .onConflict((oc,) =>
        oc.columns(["instance_id", "project_id",],).doUpdateSet({
          caps,
          last_heartbeat_at: now,
        },)
      )
      .execute();

    return toInstanceProject((await selectRow())!,);
  }

  if (caller.bypassCredentialBinding) {
    await database
      .insertInto("instance_projects",)
      .values({
        instance_id: input.instanceId,
        project_id: input.projectId,
        caps,
        last_heartbeat_at: now,
        credential_id: credentialId,
      },)
      .onConflict((oc,) =>
        oc.columns(["instance_id", "project_id",],).doUpdateSet({
          caps,
          last_heartbeat_at: now,
          credential_id: credentialId,
        },)
      )
      .execute();

    return toInstanceProject((await selectRow())!,);
  }

  // ponytail: three single statements (conditional update, insert-or-nothing,
  // re-read/retry once) instead of a transaction — SQLite serializes writers,
  // so a concurrent enrol only re-reads as a conflict or a bindable NULL row.
  const conditionalUpdate = async (): Promise<bigint> => {
    const result = await database
      .updateTable("instance_projects",)
      .set({ caps, last_heartbeat_at: now, credential_id: credentialId, },)
      .where("instance_id", "=", input.instanceId,)
      .where("project_id", "=", input.projectId,)
      .where((eb,) => credentialBindable(eb, credentialId,))
      .executeTakeFirst();

    return result.numUpdatedRows;
  };

  if ((await conditionalUpdate()) === 0n) {
    const inserted = await database
      .insertInto("instance_projects",)
      .values({
        instance_id: input.instanceId,
        project_id: input.projectId,
        caps,
        last_heartbeat_at: now,
        credential_id: credentialId,
      },)
      .onConflict((oc,) => oc.columns(["instance_id", "project_id",],).doNothing())
      .executeTakeFirst();

    if (Number(inserted?.numInsertedOrUpdatedRows ?? 0n,) === 0) {
      const row = await selectRow();
      if (
        row === undefined || (row.credential_id !== null && row.credential_id !== credentialId) ||
        (await conditionalUpdate()) === 0n
      ) {
        throw new InstanceProjectCredentialConflictError(
          `Instance "${input.instanceId}" is already enrolled under a different credential in project "${input.projectId}"`,
        );
      }
    }
  }

  return toInstanceProject((await selectRow())!,);
}

/**
 * Bump an enrolment's heartbeat stamp only. Null when no row exists
 * (the route maps that to 404 — heartbeat never creates a row). A
 * non-bypass caller whose credential differs from the row's non-NULL
 * binding also reads null (route 404) — existence is never leaked.
 */
export async function touchInstanceProjectHeartbeat(
  database: Kysely<DB>,
  input: { instanceId: string; projectId: string; caller?: InstanceProjectCaller },
): Promise<InstanceProject | null> {
  const now = new Date().toISOString();
  const caller: InstanceProjectCaller = input.caller ?? { credentialId: null, bypassCredentialBinding: true, };
  let query = database
    .updateTable("instance_projects",)
    .set({ last_heartbeat_at: now, },)
    .where("instance_id", "=", input.instanceId,)
    .where("project_id", "=", input.projectId,);

  if (!caller.bypassCredentialBinding) {
    query = query.where((eb,) => credentialBindable(eb, caller.credentialId ?? null,));
  }

  const result = await query.executeTakeFirst();

  if (result.numUpdatedRows === 0n) { return null; }

  const row = await database
    .selectFrom("instance_projects",)
    .selectAll()
    .where("instance_id", "=", input.instanceId,)
    .where("project_id", "=", input.projectId,)
    .executeTakeFirst();

  return row === undefined ? null : toInstanceProject(row,);
}

/**
 * Enrolments for one project, `stale` computed at read (age past
 * INSTANCE_PROJECT_STALE_MS, or an unparseable stamp). Rows are never
 * deleted at read time; very stale credential-NULL rows are pruned at
 * gossip poll end (see pruneStaleInstanceProjects).
 */
export async function listInstanceProjects(
  database: Kysely<DB>,
  projectId: string,
): Promise<InstanceProjectListEntry[]> {
  const rows = await database
    .selectFrom("instance_projects",)
    .selectAll()
    .where("project_id", "=", projectId,)
    .orderBy("instance_id", "asc",)
    .execute();

  const now = Date.now();
  return rows.map((row,) => {
    const stamp = parseExpiryMs(row.last_heartbeat_at,);
    return {
      ...toInstanceProject(row,),
      stale: stamp === null || now - stamp > INSTANCE_PROJECT_STALE_MS,
    };
  },);
}

/**
 * Delete one enrolment; true when a row was removed. A non-bypass caller
 * whose credential differs from the row's non-NULL binding deletes
 * nothing (false -> route 404), indistinguishable from an unknown row.
 */
export async function revokeInstanceProject(
  database: Kysely<DB>,
  input: { instanceId: string; projectId: string; caller?: InstanceProjectCaller },
): Promise<boolean> {
  const caller: InstanceProjectCaller = input.caller ?? { credentialId: null, bypassCredentialBinding: true, };
  let query = database
    .deleteFrom("instance_projects",)
    .where("instance_id", "=", input.instanceId,)
    .where("project_id", "=", input.projectId,);

  if (!caller.bypassCredentialBinding) {
    query = query.where((eb,) => credentialBindable(eb, caller.credentialId ?? null,));
  }

  const result = await query.executeTakeFirst();

  return result.numDeletedRows > 0n;
}

/**
 * Delete credential-NULL enrolments whose heartbeat is strictly older
 * than the prune cutoff (now - maxAgeMs; default
 * INSTANCE_PROJECT_PRUNE_AFTER_MS). Single DELETE, returns rows removed.
 * All heartbeat writers stamp Date.toISOString() (fixed-width UTC), so
 * the lexicographic text comparison is chronological. No writer emits
 * an unparseable stamp; one comparing below the cutoff (e.g. "" ) is
 * removed, one above survives (reads flag it stale either way).
 */
export async function pruneStaleInstanceProjects(
  database: Kysely<DB>,
  opts?: { now?: () => number; maxAgeMs?: number },
): Promise<number> {
  const cutoff = toDate(
    (opts?.now?.() ?? Date.now()) - (opts?.maxAgeMs ?? INSTANCE_PROJECT_PRUNE_AFTER_MS),
  ).toISOString();

  const result = await database
    .deleteFrom("instance_projects",)
    .where("credential_id", "is", null,)
    .where("last_heartbeat_at", "<", cutoff,)
    .executeTakeFirst();

  return Number(result.numDeletedRows,);
}
