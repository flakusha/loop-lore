// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Gossip transport for instance_projects (moved from project-service.ts):
 * bounded advertisement assembly, ingest with sender binding, and the
 * complete-advertisement revocation sweep.
 */
import { type Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { getChildLogger, } from "../logger";
import { safeJsonStringify, } from "../utils";
import { toDate, } from "../utils/date";
import { instanceCapsError, instanceIdError, type InstanceProject, toInstanceProject, } from "./instance-rows";

// ── gossip transport for instance_projects ───────────────────────────────

/** Hard cap on enrolment entries one gossip advertisement may carry. */
export const GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES = 64;
const GOSSIP_PROJECT_ID_MAX_LEN = 256;

/** Outcome of one gossip ingest batch. */
export interface GossipInstanceProjectIngestSummary {
  stored: number;
  dropped: number;
  /** Revoked rows swept; present only when rows were deleted (additive-safe). */
  deleted?: number;
  /** Entries dropped because their project is absent from the local registry; present only when > 0. */
  droppedUnknownProject?: number;
}

/**
 * Own enrolment rows for the gossip advertisement, bounded to the gossip
 * cap and ordered by project id (deterministic truncation).
 */
export async function listOwnInstanceProjectsForGossip(
  database: Kysely<DB>,
  instanceId: string,
): Promise<InstanceProject[]> {
  const rows = await database
    .selectFrom("instance_projects",)
    .selectAll()
    .where("instance_id", "=", instanceId,)
    .orderBy("project_id", "asc",)
    .limit(GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,)
    .execute();

  return rows.map((row,) => toInstanceProject(row,));
}

/** Own enrolment row count (uncapped) for the gossip completeness signal. */
export async function countOwnInstanceProjectsForGossip(
  database: Kysely<DB>,
  instanceId: string,
): Promise<number> {
  const row = await database
    .selectFrom("instance_projects",)
    .select((eb,) => eb.fn.countAll<number>().as("n",))
    .where("instance_id", "=", instanceId,)
    .executeTakeFirst();

  return Number(row?.n ?? 0,);
}

/**
 * Delete sender-bound credential-NULL enrolments absent from a complete
 * revocation advertisement. The caller gates on completeness, so this
 * sweep only ever runs for provably complete lists. Never throws.
 */
async function sweepRevokedGossipEnrolments(
  database: Kysely<DB>,
  senderId: string,
  listedProjectIds: ReadonlySet<string>,
  log: ReturnType<typeof getChildLogger>,
): Promise<number> {
  try {
    let query = database
      .deleteFrom("instance_projects",)
      .where("instance_id", "=", senderId,)
      .where("credential_id", "is", null,);

    if (listedProjectIds.size > 0) {
      query = query.where("project_id", "not in", [...listedProjectIds,],);
    }

    const result = await query.executeTakeFirst();
    return Number(result.numDeletedRows,);
  } catch (error) {
    log?.warn("gossip enrolment revocation sweep failed", {
      senderInstanceId: senderId,
      error: String(error,),
    },);

    return 0;
  }
}

/**
 * Ingest enrolment entries gossiped by a peer. Sender binding: only
 * entries whose instanceId equals the sender identity (the instanceId
 * declared by the advertisement fetched from the known peer origin)
 * are stored; anything else is dropped and logged, never stored.
 * Credential preservation: inserts bind credential NULL and updates
 * never touch credential_id, so a credential-bound row keeps its
 * binding. Unknown projects are skipped and logged (no stub rows;
 * registries are per-instance). Heartbeats are stamped at receipt
 * time: the gossip cron polls every minute, well inside the 300 s
 * stale window, so peer clock skew never enters local rows. A bad
 * entry never fails the batch.
 *
 * Revocation: when the advertisement is provably complete (below),
 * sender-bound credential-NULL rows absent from the list are deleted.
 */
export async function ingestGossipInstanceProjects(
  database: Kysely<DB>,
  senderInstanceId: unknown,
  rawEntries: unknown,
  opts?: { now?: () => number; instanceProjectsTotal?: unknown },
): Promise<GossipInstanceProjectIngestSummary> {
  const log = getChildLogger("projects/gossip-enrolments",);
  const total = Array.isArray(rawEntries,) ? rawEntries.length : 0;
  const senderError = instanceIdError(senderInstanceId,);
  if (senderError !== null) {
    log?.warn("gossip enrolment batch dropped: invalid sender instanceId", {
      error: senderError,
      entries: total,
    },);

    return { stored: 0, dropped: total, };
  }

  if (!Array.isArray(rawEntries,)) { return { stored: 0, dropped: 0, }; }
  const senderId = senderInstanceId as string;
  const now = toDate(opts?.now?.() ?? Date.now(),).toISOString();
  const knownProjects = new Map<string, boolean>();
  let stored = 0;
  let droppedUnknownProject = 0;
  let dropped = total - Math.min(total, GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,);
  const entries = rawEntries.slice(0, GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES,);
  // Deletion is allowed only for a provably complete advertisement:
  // total present, equal to the listed count, and within the cap.
  // Legacy/truncated advertisements never delete. Any malformed entry
  // (bad shape, mismatched sender, bad caps, failed upsert) suppresses
  // deletions for the batch; unknown-but-listed projects stay present.
  const advertisedTotal = opts?.instanceProjectsTotal;
  const complete = typeof advertisedTotal === "number" && Number.isInteger(advertisedTotal,) &&
    advertisedTotal >= 0 && advertisedTotal === total &&
    advertisedTotal <= GOSSIP_INSTANCE_PROJECTS_MAX_ENTRIES;

  const listedProjectIds = new Set<string>();
  let suppressDeletions = false;
  for (let index = 0; index < entries.length; index++) {
    const drop = (reason: string, invalid = true,): void => {
      dropped++;
      if (invalid) { suppressDeletions = true; }
      log?.warn("gossip enrolment entry dropped", { reason, index, senderInstanceId: senderId, },);
    };

    const raw: unknown = entries[index];
    if (typeof raw !== "object" || raw === null) {
      drop("entry is not an object",);
      continue;
    }

    const entry = raw as { instanceId?: unknown; projectId?: unknown; caps?: unknown };
    if (entry.instanceId !== senderId) {
      drop("entry instanceId does not match sender",);
      continue;
    }

    if (
      typeof entry.projectId !== "string" || entry.projectId.trim() === "" ||
      entry.projectId.length > GOSSIP_PROJECT_ID_MAX_LEN || /[\u0000-\u001f\u007f]/.test(entry.projectId,)
    ) {
      drop("invalid projectId",);
      continue;
    }

    const capsError = instanceCapsError(entry.caps,);
    if (capsError !== null) {
      drop(capsError,);
      continue;
    }

    const projectId = entry.projectId;
    listedProjectIds.add(projectId,);
    let known = knownProjects.get(projectId,);
    if (known === undefined) {
      const project = await database
        .selectFrom("projects",)
        .select("id",)
        .where("id", "=", projectId,)
        .executeTakeFirst();

      known = project !== undefined;
      knownProjects.set(projectId, known,);
    }

    if (!known) {
      droppedUnknownProject++;
      drop("unknown project", false,);
      continue;
    }

    try {
      const capsResult = safeJsonStringify((entry.caps as string[] | undefined) ?? [],);
      if (!capsResult.ok) {
        drop("caps must be JSON-serializable",);
        continue;
      }

      const caps = capsResult.value;
      await database
        .insertInto("instance_projects",)
        .values({
          instance_id: senderId,
          project_id: projectId,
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

      stored++;
    } catch (error) {
      drop(`upsert failed: ${String(error,)}`,);
    }
  }

  let deleted = 0;
  if (complete && !suppressDeletions) {
    deleted = await sweepRevokedGossipEnrolments(database, senderId, listedProjectIds, log,);
  }

  if (deleted > 0) {
    log?.warn("gossip enrolments deleted after complete revocation advertisement", {
      senderInstanceId: senderId,
      deleted,
      listed: listedProjectIds.size,
    },);
  }

  const summary: GossipInstanceProjectIngestSummary = { stored, dropped, };
  if (deleted > 0) { summary.deleted = deleted; }
  if (droppedUnknownProject > 0) { summary.droppedUnknownProject = droppedUnknownProject; }
  return summary;
}
