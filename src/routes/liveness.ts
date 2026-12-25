// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Liveness & Readiness probes.
 *
 * - `GET /health/live`  — process is up. Never touches DB/providers.
 * - `GET /health/ready` — DB reachable + migrations present. 503 otherwise.
 *
 * Both are OPT-IN via `config.observability.health.*` (default off). When a
 * probe is disabled, its route is NOT mounted (not merely hidden), so an
 * unprovisioned surface returns 404 rather than advertising readiness.
 */
import { Elysia, t, } from "elysia";
import { sql, } from "kysely";
import type { Db, } from "../db";
import { getIntegrityState, } from "../integrity/state";
import { collectStartupChecks, isStartupReady, STARTUP_CHECK_IDS, } from "../server/startup-checks";
import { toDate, } from "../utils/date";
import { ErrorResponse, } from "../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "./http-utils";
import type { ConfigHandlerOpts, } from "./http-utils/handler-context";

const startTime = Date.now();

/**
 * Whether the database answers a trivial query (readiness).
 * @param database
 */
async function databaseReady(database: Db,): Promise<boolean> {
  try {
    await sql`SELECT 1`.execute(database,);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param opts
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function livenessRoutes(opts: ConfigHandlerOpts,): Elysia {
  const { database, config, } = opts;
  const app = new Elysia();
  const health = config.observability.health;

  if (health.liveness) {
    app.get("/health/live", () => {
      return jsonResponse({
        status: "ok",
        uptime: Math.floor((Date.now() - startTime) / 1000,),
        timestamp: new Date().toISOString(),
      },);
    }, {
      detail: {
        summary: "Liveness probe",
        description: "Returns 200 while the process is up. No auth, no DB access.",
        tags: ["Health",],
      },
    },);
  }

  if (health.readiness) {
    app.get("/health/ready", async () => {
      if (!await databaseReady(database,)) {
        return jsonError({
          message: "Service not ready: database unreachable",
          status: HttpStatus.ServiceUnavailable,
        },);
      }

      if (!isStartupReady()) {
        return jsonError({
          message: "Service starting",
          status: HttpStatus.ServiceUnavailable,
          data: {
            status: "pending",
            checks: STARTUP_CHECK_IDS.map((id,) => ({ id, ok: false, required: true, pending: true, })),
          },
        },);
      }

      const report = await collectStartupChecks({ config, database, },);
      if (!report.requiredOk || report.pending.length > 0) {
        return jsonError({
          message: `Service not ready: ${
            [
              ...report.checks.filter((c,) => c.required && (!c.ok || c.pending === true)).map((c,) => c.id),
            ].join(", ",)
          }`,
          status: HttpStatus.ServiceUnavailable,
          data: { status: "pending", checks: report.checks, pending: report.pending, paths: report.paths, },
        },);
      }

      const integrity = getIntegrityState();
      return jsonResponse({
        status: "ok",
        checks: { database: "ok", migrations: "ok", },
        report: report.checks,
        integrity: {
          verdict: integrity.verdict,
          detail: integrity.detail,
          checkedAt: integrity.checkedAtMs === null
            ? null
            : toDate(integrity.checkedAtMs,).toISOString(),
          uncleanShutdown: integrity.uncleanShutdown,
          safeMode: integrity.safeMode,
        },
        timestamp: new Date().toISOString(),
      },);
    }, {
      response: {
        200: t.Any(),
        503: ErrorResponse,
      },
      detail: {
        summary: "Readiness probe",
        description: "200 when all required startup checks pass; 503 while booting or when one fails. No auth.",
        tags: ["Health",],
      },
    },);
  }

  return app;
}
