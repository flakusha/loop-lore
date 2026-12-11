// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeFetch, } from "../../utils";

import type { ServerExternalHost, ServerInstance, } from "./types";

/**
 * Start periodic health checks on all managed servers.
 * Logs warning on first failure, error on repeated failures.
 * @param host
 * @returns {void}
 */
export function startLivenessProbes(host: ServerExternalHost,): void {
  if (host.probeTimer) { return; }
  host.probeTimer = setInterval(() => {
    void (async () => {
      try {
        await checkAllLiveliness(host,);
      } catch {
        /* liveness probe — non-critical */
      }
    })();
  }, host.PROBE_INTERVAL_MS,);

  host.log.debug("Liveliness probes started", { intervalMs: host.PROBE_INTERVAL_MS, },);
}

/**
 * Stop periodic health checks
 * @param host
 * @returns {void}
 */
export function stopLivenessProbes(host: ServerExternalHost,): void {
  if (!host.probeTimer) {
    return;
  }

  clearInterval(host.probeTimer,);
  host.probeTimer = null;
  host.log.debug("Liveliness probes stopped",);
}

/**
 * Run a single liveness check against all managed instances
 * @param host
 * @returns {Promise<void>}
 */
export async function checkAllLiveliness(host: ServerExternalHost,): Promise<void> {
  for (const instance of host.instances) {
    const alive = await probeInstance(instance,);
    if (!alive) {
      let port: number | undefined;
      try {
        port = instance.port;
      } catch {
        port = undefined;
      }

      host.log.warn("External server unresponsive", {
        type: instance.type,
        port,
        pid: instance.pid,
      },);
    }
  }
}

/**
 * Probe a single instance — returns true if responsive
 * @param instance
 */
export async function probeInstance(instance: ServerInstance,): Promise<boolean> {
  try {
    if (instance.type === "llama-cpp") {
      const result = await safeFetch<string>(`http://127.0.0.1:${instance.port}/health`, {
        timeout: 5_000,
        parseJson: false,
      },);

      return result.ok;
    }

    if (instance.type === "llama-swap") {
      // llama-swap serves GET /health with body "OK" (upstream server.go:457).
      const result = await safeFetch<string>(`http://127.0.0.1:${instance.port}/health`, {
        timeout: 5_000,
        parseJson: false,
      },);

      // Non-2xx (404/500) surfaces as ok:false with no body — dead.
      return result.ok && result.data === "OK";
    }

    // honkbox serves a UI fallback on `/` for any path, so that 200 says
    // nothing about the API; its auth-exempt readiness endpoint is `/health`.
    if (instance.type === "honkbox") {
      const health = await safeFetch<string>(`http://127.0.0.1:${instance.port}/health`, {
        timeout: 5_000,
        parseJson: false,
      },);

      const body = health.ok ? health.data.trim() : "";
      return health.ok && (body === "OK" || /"status"\s*:\s*"ok"/u.test(body,));
    }

    // sd-cpp: any TCP response = alive
    const result = await safeFetch(`http://127.0.0.1:${instance.port}/`, {
      timeout: 5_000,
    },);

    return result.ok || result.status !== undefined;
  } catch {
    return false;
  }
}
