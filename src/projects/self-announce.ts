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
 * Projects registered after boot enrol at registration time via
 * {@link announceInstanceProject} (wired in the harness projects route);
 * the heartbeat tick re-lists own rows, so those rows are then touched
 * like boot-announced ones.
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
 * enrol nothing (logged) rather than throwing into boot. Boot keeps
 * bypass semantics deliberately: boot is internal authority and may
 * rebind rows to NULL; announce-on-register must not (preserving path).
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

/** Identity announced at boot (this instance's id + caps), for announce-on-register. */
export interface SelfAnnounceIdentity {
  instanceId: string;
  caps: string[];
}

let bootIdentity: SelfAnnounceIdentity | undefined;

/** Boot identity recorded by {@link startSelfAnnounce} (a copy; undefined pre-boot or after stop). */
export function getSelfAnnounceIdentity(): SelfAnnounceIdentity | undefined {
  return bootIdentity === undefined
    ? undefined
    : { instanceId: bootIdentity.instanceId, caps: [...bootIdentity.caps,], };
}

/** Test-only reset: clear the boot identity (mirrors `resetAdvertisedBindForTests`). */
export function resetSelfAnnounceIdentityForTests(): void {
  bootIdentity = undefined;
}

/**
 * Enrol this instance on ONE newly registered project (announce-on-register),
 * via the credential-preserving enrol path (insert binds NULL; conflict
 * updates only caps + heartbeat, never `credential_id` — unlike the boot
 * bypass, a credential enrolment landing mid-announce survives intact).
 * Fail-soft: invalid instanceId/caps or any
 * enrol failure (e.g. unknown-project FK) logs and returns null — never
 * throws into the registration request.
 * @returns the enrolment row written, or null when not enrolled
 */
export async function announceInstanceProject(
  database: Kysely<DB>,
  opts: { instanceId: string; caps?: string[]; projectId: string },
): Promise<InstanceProject | null> {
  const idError = instanceIdError(opts.instanceId,);
  if (idError !== null) {
    getChildLogger("projects/self-announce",)?.warn("announce-on-register skipped: invalid instanceId", {
      error: idError,
      projectId: opts.projectId,
    },);

    return null;
  }

  const capsErr = instanceCapsError(opts.caps,);
  if (capsErr !== null) {
    getChildLogger("projects/self-announce",)?.warn("announce-on-register skipped: invalid caps", {
      error: capsErr,
      projectId: opts.projectId,
    },);

    return null;
  }

  try {
    return await enrolInstanceProject(database, {
      instanceId: opts.instanceId,
      projectId: opts.projectId,
      caps: opts.caps,
      preserveCredentialBinding: true,
    },);
  } catch (error) {
    getChildLogger("projects/self-announce",)?.warn("announce-on-register failed", {
      projectId: opts.projectId,
      error: String(error,),
    },);

    return null;
  }
}

/**
 * Announce-on-register for a project that may already have an enrolment
 * (canonical-id creation after a rekey): enrols only when no row exists
 * for (instance, project) — one indexed PK lookup — via the
 * credential-preserving {@link announceInstanceProject}. Fail-soft like
 * that helper (logs, returns null, never throws into the read).
 * @returns the enrolment row written, or null when already enrolled / not enrolled
 */
export async function announceInstanceProjectIfAbsent(
  database: Kysely<DB>,
  opts: { instanceId: string; caps?: string[]; projectId: string },
): Promise<InstanceProject | null> {
  try {
    const existing = await database
      .selectFrom("instance_projects",)
      .select("instance_id",)
      .where("instance_id", "=", opts.instanceId,)
      .where("project_id", "=", opts.projectId,)
      .executeTakeFirst();

    if (existing !== undefined) { return null; }
  } catch (error) {
    getChildLogger("projects/self-announce",)?.warn("announce-on-register presence check failed", {
      projectId: opts.projectId,
      error: String(error,),
    },);

    return null;
  }

  return announceInstanceProject(database, opts,);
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
  if (!selfAnnounceEnabled(opts.env,)) {
    bootIdentity = undefined;
    return undefined;
  }

  try {
    const enrolled = await announceInstanceProjects(database, opts,);
    const heartbeatStop = startInstanceProjectHeartbeat(database, { instanceId: opts.instanceId, },);
    if (instanceIdError(opts.instanceId,) === null) {
      bootIdentity = {
        instanceId: opts.instanceId,
        caps: enrolled[0]?.caps ?? (instanceCapsError(opts.caps,) === null ? [...(opts.caps ?? []),] : []),
      };
    }

    const stop = (): void => {
      heartbeatStop();
      if (bootIdentity?.instanceId === opts.instanceId) { bootIdentity = undefined; }
    };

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
