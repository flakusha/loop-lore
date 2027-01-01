// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import type { CharacterSystemsExport, } from "../../characters/exporters/character-systems";
import { importCharacterSystems, } from "../../characters/importers/character-systems";
import { getChildLogger, } from "../../logger";
import { safeFetch, } from "../../utils";
import { requestAuth, } from "../http-utils/handler-context";

import { requireAssetOwner, } from "../../assets/controller";
import { validateFetchUrl, } from "../../utils/url-validation";
import {
  ActorIdParams,
  CharacterSystemsImportUrlBody,
  ErrorResponse,
  SuccessResponse,
} from "../../validation/schemas";
import { checkActorOwnership, } from "../actor-auth";
import { forbiddenResponse as forbidden, HttpStatus, jsonCreated, jsonError, withUserAuth, } from "../http-utils";
import { requireWorldOwner, } from "../worlds/access";
import type { HandlerOpts, } from "./types";

/**
 * Authorize an import bundle's target world and avatar assets before any rows
 * are written. Returns the denial Response, or null when every target is
 * owned by the caller.
 * @param database
 * @param userId
 * @param userRole
 * @param worldId - Target world, when the import is world-scoped
 * @param data - Bundle payload (untrusted parsed JSON)
 * @returns denial Response, or null when allowed
 */
async function authorizeImport(
  database: HandlerOpts["database"],
  userId: string,
  userRole: string | null,
  worldId: string | undefined,
  data: unknown,
): Promise<Response | null> {
  if (worldId) {
    const worldErr = await requireWorldOwner(database, worldId, userId, userRole,);
    if (worldErr) { return worldErr; }
  }

  for (const assetId of avatarAssetIds(data,)) {
    const assetErr = await requireAssetOwner(database, assetId, userId,);
    if (assetErr instanceof Response) { return assetErr; }
  }

  return null;
}

/**
 * Collect string avatar asset ids from an untrusted import bundle.
 * @param data - Bundle payload (untrusted parsed JSON)
 * @returns the avatar asset ids present in the bundle
 */
function avatarAssetIds(data: unknown,): string[] {
  if (typeof data !== "object" || data === null || !("avatars" in data)) { return []; }
  const avatars = data.avatars;
  if (typeof avatars !== "object" || avatars === null || !("avatars" in avatars)) { return []; }
  const avatarList = avatars.avatars;
  if (!Array.isArray(avatarList,)) { return []; }

  const ids: string[] = [];
  for (const avatar of avatarList) {
    if (typeof avatar !== "object" || avatar === null || !("assetId" in avatar)) { continue; }
    if (typeof avatar.assetId === "string" && avatar.assetId !== "") { ids.push(avatar.assetId,); }
  }

  return ids;
}

/**
 * Import sub-plugin — import character systems data from body or remote URL.
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function importRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, resolveHost, } = opts;

  return (
    new Elysia({ name: "character-io-import", },)
      // ── Import Systems Data ─────────────────────────────────
      .post(`${prefix}/actors/:actorId/systems/import`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { actorId, } = ctx.params;
          if (!await checkActorOwnership(database, actorId, userId, requestAuth(ctx,).userRole,)) {
            return forbidden(requestAuth(ctx,).t?.("errors.forbidden",) ?? "Forbidden",);
          }

          const body = ctx.body as CharacterSystemsExport & { worldId?: string };
          if (!body?.version) {
            return jsonError({
              message: requestAuth(ctx,).t?.("import.invalidImportData",) ?? "Invalid import data: missing version",
              status: HttpStatus.BadRequest,
            },);
          }

          // Resolve an optional target world so world-scoped traits/mood/
          // relationships can be imported (matches GET/POST export ?worldId=).
          const worldId = body.worldId;

          const denied = await authorizeImport(database, userId, requestAuth(ctx,).userRole, worldId, body,);
          if (denied) { return denied; }

          const result = await importCharacterSystems(database, actorId, body, worldId,);

          return jsonCreated({
            success: result.errors.length === 0,
            imported: {
              traits: result.traitsImported,
              mood: result.moodImported,
              relationships: result.relationshipsImported,
              avatars: result.avatarsImported,
              licensing: result.licensingImported,
              availability: result.availabilityImported,
              worldSetup: result.worldSetupImported,
            },
            errors: result.errors,
          },);
        },), {
        params: ActorIdParams,
        response: {
          201: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
        detail: {
          summary: "Import character systems data from body",
          description:
            "Imports character systems data from a JSON payload in the request body. Validates version and returns import results.",
          tags: ["Characters", "Import/Export",],
        },
      },)
      // ── Import Systems Data from URL ────────────────────────
      .post(`${prefix}/actors/:actorId/systems/import/url`, (ctx,) =>
        withUserAuth(ctx, async (userId,) => {
          const { actorId, } = ctx.params;
          if (!await checkActorOwnership(database, actorId, userId, requestAuth(ctx,).userRole,)) {
            return forbidden(requestAuth(ctx,).t?.("errors.forbidden",) ?? "Forbidden",);
          }

          const url = ctx.body.url;
          if (!url) {
            return jsonError({ message: "url is required", status: HttpStatus.BadRequest, },);
          }

          // SSRF protection: only http(s), and every address the hostname
          // resolves to must be public. Testing the hostname string alone is not
          // enough — a public name can point at 10.x/127.x/169.254.x.
          const urlCheck = await validateFetchUrl(url, { resolve: resolveHost, },);
          if (!urlCheck.ok) {
            return jsonError({
              message: urlCheck.error ?? "URL resolves to a private or restricted address",
              status: HttpStatus.BadRequest,
            },);
          }

          try {
            const fetched = await safeFetch<CharacterSystemsExport>(url, {
              timeout: 5_000,
              handle401: false,
              // The URL was validated above; a redirect would fetch an
              // unvalidated target, so refuse to follow one.
              redirect: "error",
            },);

            if (!fetched.ok) {
              getChildLogger("character-io-import",)?.warn("character systems URL fetch failed", {
                actorId,
                url,
                error: fetched.error.message,
              },);

              return jsonError({
                message: "Failed to fetch character systems data from URL",
                status: HttpStatus.BadRequest,
              },);
            }

            const data = fetched.data;
            const worldId = "worldId" in ctx.body && typeof ctx.body.worldId === "string"
              ? ctx.body.worldId
              : undefined;

            const denied = await authorizeImport(database, userId, requestAuth(ctx,).userRole, worldId, data,);
            if (denied) { return denied; }
            const result = await importCharacterSystems(database, actorId, data, worldId,);

            return jsonCreated({
              success: result.errors.length === 0,
              imported: {
                traits: result.traitsImported,
                mood: result.moodImported,
                relationships: result.relationshipsImported,
                avatars: result.avatarsImported,
                licensing: result.licensingImported,
                availability: result.availabilityImported,
                worldSetup: result.worldSetupImported,
              },
              errors: result.errors,
            },);
          } catch (error: unknown) {
            getChildLogger("character-io-import",)?.error(
              `character systems URL import failed actorId=${actorId} url=${url}`,
              error instanceof Error ? error : new Error(String(error,),),
            );

            return jsonError({
              message: "Failed to import character systems data from URL",
              status: HttpStatus.InternalServerError,
            },);
          }
        },), {
        params: ActorIdParams,
        body: CharacterSystemsImportUrlBody,
        response: {
          201: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
        detail: {
          summary: "Import character systems data from URL",
          description:
            "Fetches character systems data from a remote URL and imports it. Includes SSRF protection blocking private IPs and non-HTTP protocols.",
          tags: ["Characters", "Import/Export",],
        },
      },)
  );
}
