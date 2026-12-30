// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin harness settings read/write (`/harness/settings` +
 * `/harness/settings/nonprogramming-ack`). Split out of `index.ts` for the
 * file-size gate; handlers are moved verbatim and the sub-plugin
 * self-guards with `admin.system`, like the sibling harness sub-plugins.
 * Profile CRUD under the same settings surface lives in
 * `settings-profiles.ts`.
 *
 * `/harness/settings` is the admin settings surface — read side is the
 * store view; the write side persists the enable flag and per-profile ToS
 * greyzone acknowledgements through the existing config save path
 * (`saveHarnessAdminSettings` → `system_config`, round-tripped through
 * `validateAcpProfiles`).
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  HarnessSettingsResponse,
} from "../../frontend/alpine/admin-harness-schema";
import type { TosUseClass, } from "../../generation/routing/task-signal";
import {
  saveHarnessAdminSettings,
  saveNonprogrammingTosAck,
  saveNonprogrammingTosAcks,
} from "../../integrations/harness/admin-settings";
import { saveRepoAccessSettings, } from "../../integrations/harness/repo-access";
import { isHarnessRuntimeComposed, } from "../../integrations/harness/runtime";
import { getChildLogger, } from "../../logger";
import { requirePermission, } from "../../middleware/permissions";
import { asError, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { settingsWithAvailability, unknownFlavor, } from "./settings-view";

/**
 * Build the harness settings sub-plugin.
 * @param opts - injected database handle (the settings write path persists
 *   through `system_config`, like every other admin surface plugin).
 * @param prefix - mount prefix, matching the parent plugin.
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function harnessSettingsRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api/v1",) {
  const guard = requirePermission("admin.system",);
  // The 200 body is the schema the web client already decodes with, imported
  // from there so the declared output and the `parseOr` input cannot drift. That
  // module is a leaf (it imports nothing but typebox), so this edge cannot cycle
  // back into the server.
  const denied = { 403: ErrorResponse, } as const;
  return new Elysia({ name: "harness-settings", },)
    .guard({ beforeHandle: guard, }, (app,) =>
      app
        .get(`${prefix}/harness/settings`, async (ctx,) => {
          const q = ctx.query as Record<string, string | undefined>;

          try {
            return jsonResponse(await settingsWithAvailability(q.refresh === "1",),);
          } catch (error) {
            // A configured profile whose `harness` flavor the provider-ToS
            // matrix does not know is a SERVER-side config defect: the config
            // validator only checks flavors while `harness.acp.enabled` is
            // true, so a typo'd flavor in a disabled config survives to the
            // decoration step. The throw used to escape the handler and
            // answer a plain-text 500; it now answers the error envelope and
            // names only the offending flavor. The real cause is logged.
            getChildLogger("routes.harness",)?.error("Harness settings read failed", asError(error,),);
            const flavor = unknownFlavor();

            return jsonError({
              message: flavor === undefined
                ? "Harness settings could not be read"
                : `Harness profile flavor "${flavor}" is not a known provider flavor`,
              status: HttpStatus.InternalServerError,
              code: ErrorCode.ServerError,
            },);
          }
        }, {
          query: t.Object({ refresh: t.Optional(t.String({},),), },),
          // The 500 is declared because the handler can answer it: an
          // unknown provider flavor is a server-side config defect. The
          // generated OpenAPI spec reads this map, so an undeclared 500
          // would ship a spec that under-documents the endpoint.
          response: { 200: HarnessSettingsResponse, ...denied, 422: ErrorResponse, 500: ErrorResponse, },
        },)
        .put(`${prefix}/harness/settings`, async (ctx,) => {
          const body = ctx.body as {
            enabled?: boolean;
            acknowledgements?: Record<string, boolean>;
            nonprogrammingAcknowledgements?: Record<string, boolean>;
            repoAccessEnabled?: boolean;
          };

          try {
            if (body.nonprogrammingAcknowledgements !== undefined) {
              await saveNonprogrammingTosAcks(database, body.nonprogrammingAcknowledgements,);
            }

            await saveHarnessAdminSettings(database, {
              enabled: body.enabled,
              acknowledgements: body.acknowledgements,
            },);

            // RSI repo-access tier (DANGEROUS, default off): persisted
            // through its own system_config row + override store. Only this
            // admin-gated endpoint flips it — nothing auto-enables it.
            await saveRepoAccessSettings(database, {
              enabled: body.repoAccessEnabled,
            },);

            if (body.enabled === true && !isHarnessRuntimeComposed()) {
              getChildLogger("routes.harness",)?.warn(
                "Harness enabled via admin without a boot-composed runtime; restart required",
                { restartRequired: true, },
              );
            }

            return jsonResponse(await settingsWithAvailability(false,),);
          } catch (error) {
            // The save path validates before persisting (unknown profile,
            // non-boolean ack, non-serializable value) — a rejected patch is
            // a client error and nothing was written.
            return jsonError({
              message: String(error,),
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }
        }, {
          body: t.Object({
            enabled: t.Optional(t.Boolean({},),),
            acknowledgements: t.Optional(t.Record(t.String(), t.Boolean(),),),
            nonprogrammingAcknowledgements: t.Optional(t.Record(t.String(), t.Boolean(),),),
            repoAccessEnabled: t.Optional(t.Boolean({},),),
          },),
          response: { 200: HarnessSettingsResponse, ...denied, 422: ErrorResponse, },
        },)
        .put(`${prefix}/harness/settings/nonprogramming-ack`, async (ctx,) => {
          const body = ctx.body as { profile: string; use: string; acknowledged: boolean };
          try {
            await saveNonprogrammingTosAck(database, {
              profile: body.profile,
              use: body.use as TosUseClass,
              acknowledged: body.acknowledged,
            },);

            return jsonResponse(await settingsWithAvailability(false,),);
          } catch (error) {
            return jsonError({
              message: String(error,),
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }
        }, {
          body: t.Object({
            profile: t.String({ minLength: 1, },),
            use: t.String({ minLength: 1, },),
            acknowledged: t.Boolean({},),
          },),
          response: { 200: HarnessSettingsResponse, ...denied, 400: ErrorResponse, 422: ErrorResponse, },
        },),);
}
