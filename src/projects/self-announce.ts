// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * self-announce.ts — boot self-announce + heartbeat for `instance_projects`
 * (D-5 follow-up). At boot this instance enrols itself on every project in
 * the registry cache and then heartbeats those rows on a timer, so
 * `listInstanceProjects` shows live instances without an operator having
 * to POST an enrolment by hand. Boot context is internal: enrolments use
 * the bypass caller (credential NULL).
 *
 * Everything here is fail-soft: announcing must never block or fail boot.
 * Projects registered after boot announce at the next boot (no watcher).
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { getChildLogger, } from "../logger";
import {
  enrolInstanceProject,
  instanceCapsError,
  instanceIdError,
  type InstanceProject,
  type InstanceProjectCaller,
  revokeInstanceProject,
  touchInstanceProjectHeartbeat,
} from "./project-service";

/** Bypass caller for boot-context lifecycle writes (binds credential NULL). */
const BOOT_CALLER: InstanceProjectCaller = { credentialId: null, bypassCredentialBinding: true, };

/**
 * Heartbeat cadence: strictly under the 300 s stale window
 * (`INSTANCE_PROJECT_STALE_MS`). 120 s tolerates one missed/failed tick
 * (240 s still reads fresh) while bounding stale-propagation lag.
 */
export const INSTANCE_PROJECT_HEARTBEAT_MS = 120_000;

/** Opt-out env (mirrors `LOOP_LORE_NO_AUTOSTART`): announcing is default ON. */
export const SELF_ANNOUNCE_OPT_OUT_ENV = "LOOP_LORE_NO_SELF_ANNOUNCE";

/** Whether boot self-announce runs under `env` (default ON; `=1` opts out). */
export function selfAnnounceEnabled(env: Record<string, string | undefined> = process.env,): boolean {
  return env[SELF_ANNOUNCE_OPT_OUT_ENV] !== "1";
}

/**
 * Enrol this instance on every project currently in the registry
 * (FK requires registered projects; an empty registry is a no-op).
 * Upsert: a restart refreshes caps + heartbeat. Invalid instanceId/caps
 * enrol nothing (logged) rather than throwing into boot.
 * @returns the enrolment rows written, in project-id order
 */
export async function announceInstanceProjects(
  database: Kysely<DB>,
  opts: { instanceId: string; caps?: string[] },
): Promise<InstanceProject[]> {
  const idError = instanceIdError(opts.instanceId,);
  if (idError !== null) {
    getChildLogger("projects/self-announce",)?.warn("boot self-announce skipped: invalid instanceId", {
      error: idError,
    },);

    return [];
  }

  let caps = opts.caps ?? [];
  const capsErr = instanceCapsError(caps,);
  if (capsErr !== null) {
    getChildLogger("projects/self-announce",)?.warn("boot self-announce caps invalid; announcing with []", {
      error: capsErr,
    },);

    caps = [];
  }

  const projects = await database
    .selectFrom("projects",)
    .select("id",)
    .orderBy("id", "asc",)
    .execute();

  const enrolled: InstanceProject[] = [];
  for (const project of projects) {
    enrolled.push(
      await enrolInstanceProject(database, {
        instanceId: opts.instanceId,
        projectId: project.id,
        caps,
        caller: BOOT_CALLER,
      },),
    );
  }

  return enrolled;
}

/**
 * One heartbeat tick: touch every enrolment row this instance currently
 * holds. Re-listing own rows means a revoked row drops out and is never
 * recreated (touch returns null on a missing row, never inserts).
 * Per-row failures are logged and skipped; a listing failure propagates
 * to the timer, which logs it and keeps running.
 * @returns how many rows were touched fresh
 */
export async function touchAnnouncedInstanceProjects(
  database: Kysely<DB>,
  instanceId: string,
): Promise<number> {
  const rows = await database
    .selectFrom("instance_projects",)
    .select("project_id",)
    .where("instance_id", "=", instanceId,)
    .execute();

  let touched = 0;
  for (const row of rows) {
    try {
      const result = await touchInstanceProjectHeartbeat(database, {
        instanceId,
        projectId: row.project_id,
        caller: BOOT_CALLER,
      },);

      if (result !== null) { touched++; }
    } catch (error) {
      getChildLogger("projects/self-announce",)?.warn("instance-project heartbeat touch failed", {
        projectId: row.project_id,
        error: String(error,),
      },);
    }
  }

  return touched;
}

/**
 * Start the heartbeat timer for this instance; returns a stop handle.
 * Failures are logged and never thrown — the timer keeps running so a
 * transient DB error cannot silently lapse the enrolment. The timer is
 * unref'd where supported so it never keeps the process alive alone.
 */
export function startInstanceProjectHeartbeat(
  database: Kysely<DB>,
  opts: { instanceId: string; intervalMs?: number },
): () => void {
  const timer = setInterval(() => {
    void touchAnnouncedInstanceProjects(database, opts.instanceId,).catch((error: unknown,) => {
      getChildLogger("projects/self-announce",)?.warn("instance-project heartbeat tick failed", {
        error: String(error,),
      },);
    },);
  }, opts.intervalMs ?? INSTANCE_PROJECT_HEARTBEAT_MS,);

  timer.unref?.();
  return () => clearInterval(timer,);
}

/** Live boot self-announce: heartbeat stop handle + graceful-shutdown revoke. */
export interface SelfAnnounceHandle {
  /** Stop the heartbeat timer (idempotent). */
  stop(): void;
  /** Stop the timer, then revoke every row announced at boot. */
  revoke(): Promise<void>;
}

/**
 * Boot entry point (fail-soft): opt-out env -> undefined; any announce
 * failure -> logged, undefined, never throws into boot. Caps are the
 * caller's vocabulary choice (boot passes the federation-declared
 * workload classes), so this stays federation-agnostic.
 * @returns handle for shutdown wiring, or undefined when not announcing
 */
export async function startSelfAnnounce(
  database: Kysely<DB>,
  opts: { instanceId: string; caps?: string[]; env?: Record<string, string | undefined> },
): Promise<SelfAnnounceHandle | undefined> {
  if (!selfAnnounceEnabled(opts.env,)) { return undefined; }

  try {
    const enrolled = await announceInstanceProjects(database, opts,);
    const stop = startInstanceProjectHeartbeat(database, { instanceId: opts.instanceId, },);
    const projectIds = enrolled.map((row,) => row.projectId);
    return {
      stop,
      revoke: async () => {
        stop();
        for (const projectId of projectIds) {
          await revokeInstanceProject(database, {
            instanceId: opts.instanceId,
            projectId,
            caller: BOOT_CALLER,
          },);
        }
      },
    };
  } catch (error) {
    getChildLogger("projects/self-announce",)?.warn("boot self-announce failed; continuing boot", {
      error: String(error,),
    },);

    return undefined;
  }
}
