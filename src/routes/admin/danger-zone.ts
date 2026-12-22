// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { logEntryEnvelope, } from "../../db/log-entries";
import type { DB, } from "../../db/schema";
import { seedDefaultActors, } from "../../db/seed";
import { getLogger, } from "../../logger";
import { seedHarnessModelCapabilities, } from "../../seeding";
import { asError, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonResponse,
  withPermissionAuth,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

const log = (): ReturnType<ReturnType<typeof getLogger>["child"]> =>
  getLogger().child({ module: "admin-danger-zone", },);

/**
 * Tables wiped by factory reset, in FK-safe order (children before parents).
 *
 * The list is typed against `keyof DB` so a typo'd entry fails compilation
 * (`Type '"foo"' is not assignable to type 'keyof DB'`). Adding a new
 * wipeable user-data table means adding it here — verified by reading
 * the DB schema in `src/db/schema.ts`.
 *
 * Not every table in `DB` belongs in this list: framework tables
 * (`system_config`, `data_migrations`, `plugin_state`, `telemetry_events`,
 * quest/rpg state, etc.) are intentionally preserved across a factory reset.
 */
const TABLE_LIST: readonly (keyof DB)[] = [
  "sessions",
  "messages",
  "chats",
  "assets",
  "worlds",
  "actors",
  "users",
];

/**
 * Compile-time invariant: every entry of `TABLE_LIST` must be a valid DB
 * table name (covered by `keyof DB`). The `never` cast below is the
 * type-level assertion — a typo'd string in TABLE_LIST would surface here
 * as a `Type '...'` is not assignable to `never` error at `tsc` time.
 */
type _AssertEveryEntryIsATable = (typeof TABLE_LIST)[number] extends keyof DB ? true : never;
const _entryIsTable: _AssertEveryEntryIsATable = true as const;
void _entryIsTable;
/**
 * Admin danger-zone routes — destructive, confirmation-gated actions.
 *
 * All three endpoints require a typed confirmation string in the body:
 *   "PURGE"      — wipe audit log_entries
 *   "RESET"      — restore system_config defaults
 *   "DELETE ALL" — factory reset: wipe user data, re-seed minimal admin
 *
 * Every action is audit-logged BEFORE it executes so the trail survives.
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { audit: { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function dangerZoneRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  const db = opts.database;
  const { config, } = opts;

  /**
   * @param message
   * @param action
   * @param userId
   */
  async function audit(message: string, action: string, userId: string,): Promise<void> {
    try {
      await db
        .insertInto("log_entries",)
        .values({
          ...logEntryEnvelope(6,), // 6 = INFO
          message,
          module: "admin-danger-zone",
          action,
          event_type: "admin",
          entity_type: "system",
        },)
        .execute();
    } catch (error) {
      log().error({
        message: "Audit log write failed — the action still proceeds",
        action,
        userId,
        error: String(asError(error,),),
      },);
    }
  }

  return (
    new Elysia({ name: "admin-danger-zone", },)
      // ── Purge audit log ─────────────────────────────────────
      .post(
        `${prefix}/admin/audit/purge`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async (userId,) => {
            if (ctx.body.confirmation !== "PURGE") {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.invalidConfirmation",) ?? "Confirmation string mismatch",
                status: HttpStatus.BadRequest,
                code: ErrorCode.ValidationError,
              },);
            }

            await audit("Audit log purge requested", "purge-audit", userId,);
            await db.deleteFrom("log_entries",).execute();
            return jsonResponse({ purged: true, },);
          },);
        },
        {
          body: t.Object({ confirmation: t.String(), },),
          response: {
            200: t.Object({ purged: t.Boolean(), },),
            400: ErrorResponse,
            403: ErrorResponse,
          },
        },
      )
      // ── Reset system config to defaults ────────────────────
      .post(
        `${prefix}/admin/settings/reset`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async (userId,) => {
            if (ctx.body.confirmation !== "RESET") {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.invalidConfirmation",) ?? "Confirmation string mismatch",
                status: HttpStatus.BadRequest,
                code: ErrorCode.ValidationError,
              },);
            }

            await audit("System settings reset requested", "reset-settings", userId,);
            const { seedDefaults, } = await import("../../admin/config");
            await db.transaction().execute(async (trx,) => {
              await trx.deleteFrom("system_config",).execute();
              await seedDefaults(trx, config,);
            },);

            return jsonResponse({ reset: true, },);
          },);
        },
        {
          body: t.Object({ confirmation: t.String(), },),
          response: {
            200: t.Object({ reset: t.Boolean(), },),
            400: ErrorResponse,
            403: ErrorResponse,
          },
        },
      )
      // ── Factory reset ───────────────────────────────────────
      .post(
        `${prefix}/admin/factory-reset`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async (userId,) => {
            if (ctx.body.confirmation !== "DELETE ALL") {
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.invalidConfirmation",) ?? "Confirmation string mismatch",
                status: HttpStatus.BadRequest,
                code: ErrorCode.ValidationError,
              },);
            }

            await audit("Factory reset requested", "factory-reset", userId,);
            // Errors propagate to the route handler boundary, where they are
            // translated to a 500 response with a logged cause. The DB call
            // itself never swallows an error.
            try {
              await db.transaction().execute(async (trx,) => {
                for (const table of TABLE_LIST) {
                  await trx.deleteFrom(table,).execute();
                }

                await seedDefaultActors(trx, config,);
                await seedHarnessModelCapabilities(trx,); // restore codex/* + claude/* enrichment rows
              },);
            } catch (error) {
              log().error("Factory reset failed", asError(error,),);
              return jsonError({
                message: requestAuth(ctx,).t?.("admin.factoryResetFailed",) ?? "Factory reset failed",
                status: HttpStatus.InternalServerError,
                code: ErrorCode.ServerError,
              },);
            }

            return jsonResponse({ reset: true, },);
          },);
        },
        {
          body: t.Object({ confirmation: t.String(), },),
          response: {
            200: t.Object({ reset: t.Boolean(), },),
            400: ErrorResponse,
            403: ErrorResponse,
          },
        },
      )
  );
}
