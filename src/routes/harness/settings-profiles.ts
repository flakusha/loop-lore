// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin harness profile CRUD endpoints (`POST/PUT/DELETE
 * /harness/settings/profiles`). Split out of `index.ts` for the file-size
 * gate; the write path is `saveHarnessProfile`, which validates before any
 * row is written, so a rejected action is always a 400 client error.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  HarnessProfileCrudBody,
  type HarnessProfileCrudBodyView,
} from "../../frontend/alpine/admin-harness-profile-schema";
import {
  HarnessSettingsResponse,
} from "../../frontend/alpine/admin-harness-schema";
import type { HarnessProfileCrudInput, } from "../../integrations/harness/profile-crud";
import { saveHarnessProfile, } from "../../integrations/harness/profile-crud";
import { requirePermission, } from "../../middleware/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { credentialRefusal, rawJsonBody, } from "./credential-refusal";
import { settingsWithAvailability, } from "./settings-view";

/**
 * Run one admin profile CRUD action and return the refreshed settings view.
 * @param database - database handle
 * @param input - the CRUD action, already decode-checked by the route schema
 * @returns the refreshed settings view, or a 400 envelope naming the refusal.
 */
async function profileCrudResponse(database: Kysely<DB>, input: HarnessProfileCrudInput,): Promise<Response> {
  try {
    await saveHarnessProfile(database, input,);
    return jsonResponse(await settingsWithAvailability(false,),);
  } catch (error) {
    // Save validates before writing: credential shape, draft activation,
    // duplicate/unknown name and invalid profile fields all leave no row.
    return jsonError({
      message: String(error,),
      status: HttpStatus.BadRequest,
      code: ErrorCode.BadRequest,
    },);
  }
}

/** Params schema shared by the per-profile CRUD endpoints. */
const profileNameParams = t.Object({ name: t.String({ minLength: 1, },), },);

/**
 * Build the profile CRUD sub-plugin.
 * @param opts - injected database handle (the write persists through
 *   `system_config`, like every other admin surface plugin).
 * @param prefix - mount prefix, matching the parent plugin.
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function profileRoutes({ database, }: { database: Kysely<DB> }, prefix: string,) {
  return new Elysia({ name: "harness-profiles", },)
    // The body mirror strips unknown fields before the handler, so the
    // credential refusal runs on the raw JSON instead.
    .onRequest(async (ctx,) => {
      const { request, } = ctx;
      if (request.method !== "POST" && request.method !== "PUT") { return; }
      // Scoped to the profile CRUD paths only: plugin onRequest hooks run
      // app-wide, so an unscoped scan would refuse credential-bearing
      // bodies (api_key, password, token) on unrelated routes.
      if (!new URL(request.url,).pathname.includes("/harness/settings/profiles",)) { return; }
      return credentialRefusal(await rawJsonBody(request,),);
    },)
    // Admin-gated like the parent plugin: profile writes persist provider
    // credentials, so they are never anonymous.
    .guard({ beforeHandle: requirePermission("admin.system",), }, (app,) =>
      app
        .post(`${prefix}/harness/settings/profiles`, async (ctx,) => {
          const body = ctx.body as HarnessProfileCrudBodyView;
          // The schema narrows wire values and `validateAcpProfiles` re-checks
          // flavors and tier keys before any write; no new trust is introduced.
          return await profileCrudResponse(database, {
            ...body as HarnessProfileCrudInput,
            action: "add",
          },);
        }, {
          body: HarnessProfileCrudBody,
          response: { 200: HarnessSettingsResponse, 403: ErrorResponse, 400: ErrorResponse, 422: ErrorResponse, },
        },)
        .put(`${prefix}/harness/settings/profiles/:name`, async (ctx,) => {
          const { name, } = ctx.params as { name: string };
          const body = ctx.body as HarnessProfileCrudBodyView;
          return await profileCrudResponse(database, {
            ...body as HarnessProfileCrudInput,
            action: "edit",
            name,
          },);
        }, {
          params: profileNameParams,
          body: HarnessProfileCrudBody,
          response: { 200: HarnessSettingsResponse, 403: ErrorResponse, 400: ErrorResponse, 422: ErrorResponse, },
        },)
        .delete(`${prefix}/harness/settings/profiles/:name`, async (ctx,) => {
          const { name, } = ctx.params as { name: string };
          return await profileCrudResponse(database, { action: "delete", name, },);
        }, {
          params: profileNameParams,
          response: { 200: HarnessSettingsResponse, 403: ErrorResponse, 400: ErrorResponse, 422: ErrorResponse, },
        },),);
}
