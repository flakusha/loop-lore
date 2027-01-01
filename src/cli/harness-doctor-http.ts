// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Read-only `/api/v1/harness/*` readiness checks for `lolo harness doctor`. */
import { asNumber, isRecord, toErrorMessage, } from "../utils";
import { call, type HarnessOptions, } from "./harness-client";
import { httpFailure, recordsFrom, } from "./harness-doctor-http-common";
import { runsCheck, statsCheck, } from "./harness-doctor-http-history";
import {
  check,
  DEFAULT_TIMEOUT_MS,
  type HarnessDoctorCheck,
  type HarnessDoctorOptions,
} from "./harness-doctor-types";
import type { HeadlessResult, } from "./headless";

const QUEUE_PROBE_LIMIT = 20;
const RUNS_PROBE_LIMIT = 10;

function settledResult(
  settled: PromiseSettledResult<HeadlessResult<unknown>> | undefined,
): HeadlessResult<unknown> {
  if (settled === undefined) { return { ok: false, error: "probe result missing", }; }
  if (settled.status === "fulfilled") { return settled.value; }
  return { ok: false, error: toErrorMessage(settled.reason,), };
}

async function probeAll(options: HarnessDoctorOptions,) {
  const apiOptions: HarnessOptions = {
    ...(options.apiBase !== undefined ? { apiBase: options.apiBase, } : {}),
    ...(options.token !== undefined ? { token: options.token, } : {}),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  };

  const settled = await Promise.allSettled([
    call<unknown>("/api/v1/harness/settings?refresh=1", apiOptions,),
    call<unknown>("/api/v1/harness/models", apiOptions,),
    call<unknown>("/api/v1/harness/usage", apiOptions,),
    call<unknown>("/api/v1/harness/stats", apiOptions,),
    call<unknown>(`/api/v1/harness/queue?limit=${QUEUE_PROBE_LIMIT}`, apiOptions,),
    call<unknown>(`/api/v1/harness/runs?limit=${RUNS_PROBE_LIMIT}`, apiOptions,),
  ],);

  return {
    settings: settledResult(settled[0],),
    models: settledResult(settled[1],),
    usage: settledResult(settled[2],),
    stats: settledResult(settled[3],),
    queue: settledResult(settled[4],),
    runs: settledResult(settled[5],),
  };
}

function settingsCheck(result: HeadlessResult<unknown>,): HarnessDoctorCheck {
  if (!result.ok) { return httpFailure("runtime", "settings", result,); }
  if (!isRecord(result.data,)) {
    return check("runtime", "settings", "warn", "unexpected settings response shape",);
  }

  const data = result.data;
  const enabled = data.enabled === true;
  const restart = data.restartRequired === true;
  const profiles = Array.isArray(data.profiles,) ? data.profiles.filter(isRecord,) : [];
  const runtime = data.runtimeComposed === undefined
    ? "unknown"
    : data.runtimeComposed === true
    ? "composed"
    : "not composed";

  const parts = [`enabled ${enabled}`, `runtime ${runtime}`, `profiles ${profiles.length}`,];
  if (typeof data.bootEnabled === "boolean") {
    parts.push(`boot ${data.bootEnabled ? "enabled" : "disabled"}`,);
  }

  if (typeof data.repoAccessEnabled === "boolean") {
    parts.push(`repo access ${data.repoAccessEnabled ? "on" : "off"}`,);
  }

  if (restart) { parts.push("restart required",); }
  const status = enabled && (restart || data.runtimeComposed === false) ? "fail" : "ok";
  return check("runtime", "settings", status, parts.join("; ",),);
}

function modelsCheck(result: HeadlessResult<unknown>,): HarnessDoctorCheck {
  if (!result.ok) { return httpFailure("profiles", "models", result,); }
  const items = recordsFrom(result.data, "items",);
  if (items === undefined) {
    return check("profiles", "models", "warn", "unexpected models response shape",);
  }

  if (items.length === 0) { return check("profiles", "models", "warn", "no models discovered",); }

  const profiles = new Set<string>();
  let live = 0;
  for (const row of items) {
    if (typeof row.profile === "string") { profiles.add(row.profile,); }
    if (row.source === "harness") { live += 1; }
  }

  return check(
    "profiles",
    "models",
    "ok",
    `${items.length} model(s) across ${profiles.size} profile(s) (${live} harness, ${items.length - live} static)`,
  );
}

function usageCheck(result: HeadlessResult<unknown>,): HarnessDoctorCheck {
  if (!result.ok) { return httpFailure("usage", "usage", result,); }
  const items = recordsFrom(result.data, "items",);
  if (items === undefined) {
    return check("usage", "usage", "warn", "unexpected usage response shape",);
  }

  if (items.length === 0) { return check("usage", "usage", "warn", "no usage profiles reported",); }

  const open = items.filter((row,) => row.breakerOpen === true);
  const openDetail = open.map((row,) => {
    const name = typeof row.profile === "string" ? row.profile : "?";
    const cooldown = asNumber(row.breakerCooldownRemainingMs,);
    return cooldown !== undefined ? `${name} (${Math.ceil(cooldown / 1000,)}s)` : name;
  },).join(", ",);

  const trips = items.reduce((sum, row,) => sum + (asNumber(row.breakerTrips,) ?? 0), 0,);
  const caps = items.flatMap((row,) => {
    const tokens = asNumber(row.tokensPerDayCap,);
    const rpm = asNumber(row.rpmCap,);
    if (tokens === undefined && rpm === undefined) { return []; }
    const name = typeof row.profile === "string" ? row.profile : "?";
    const bits: string[] = [];
    if (tokens !== undefined) { bits.push(`${tokens} tok/day`,); }
    if (rpm !== undefined) { bits.push(`${rpm} rpm`,); }
    return [`${name} ${bits.join("/",)}`,];
  },);

  const parts = [
    `profiles ${items.length}`,
    open.length > 0 ? `breakers open ${open.length}: ${openDetail}` : `breakers open 0, trips ${trips}`,
  ];

  if (caps.length > 0) { parts.push(`caps ${caps.join("; ",)}`,); }
  return check("usage", "usage", open.length > 0 ? "warn" : "ok", parts.join("; ",),);
}

function queueCheck(result: HeadlessResult<unknown>,): HarnessDoctorCheck {
  if (!result.ok) { return httpFailure("queue", "queue", result,); }
  const items = recordsFrom(result.data, "items",);
  if (items === undefined) {
    return check("queue", "queue", "warn", "unexpected queue response shape",);
  }

  const failed = items.filter((row,) => row.status === "failed").length;
  const parts = [`turns ${items.length}`,];
  if (failed > 0) { parts.push(`failed ${failed}`,); }

  let atCeiling = false;
  const occupancy = isRecord(result.data,) ? result.data.occupancy : undefined;
  if (isRecord(occupancy,)) {
    const shared = isRecord(occupancy.shared,) ? occupancy.shared : undefined;
    const byProfile = Array.isArray(occupancy.byProfile,)
      ? occupancy.byProfile.filter(isRecord,)
      : [];

    const queued = byProfile.reduce((sum, row,) => sum + (asNumber(row.queued,) ?? 0), 0,);
    const running = byProfile.reduce((sum, row,) => sum + (asNumber(row.running,) ?? 0), 0,);
    if (byProfile.length > 0) { parts.push(`by profile queued ${queued}, running ${running}`,); }
    if (shared !== undefined) {
      const inUse = asNumber(shared.inUse,);
      const ceiling = asNumber(shared.ceiling,);
      if (inUse !== undefined) {
        parts.push(ceiling === undefined ? `shared inUse ${inUse}` : `shared ${inUse}/${ceiling}`,);
        if (ceiling !== undefined && ceiling > 0 && inUse >= ceiling) { atCeiling = true; }
      }
    }
  }

  return check("queue", "queue", atCeiling ? "warn" : "ok", parts.join("; ",),);
}

/**
 * Collect the six bounded read-only HTTP readiness checks.
 * @param options - API base/token/timeout resolution
 * @returns HTTP checks in runtime/profiles/usage/queue order
 */
export async function collectHarnessHttpChecks(
  options: HarnessDoctorOptions,
): Promise<HarnessDoctorCheck[]> {
  const probes = await probeAll(options,);
  return [
    settingsCheck(probes.settings,),
    modelsCheck(probes.models,),
    usageCheck(probes.usage,),
    queueCheck(probes.queue,),
    statsCheck(probes.stats,),
    runsCheck(probes.runs,),
  ];
}
