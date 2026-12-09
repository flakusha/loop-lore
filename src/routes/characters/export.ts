// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type Context, Elysia, t, } from "elysia";
import { readFileSync, } from "node:fs";
import { cardExtensions, cardTags, } from "../../characters/card-settings";
import { createCharx, } from "../../characters/charx";
import { exportToCcV2Json, } from "../../characters/exporters/ccv2";
import { exportToCcV3, exportToCcV3Json, } from "../../characters/exporters/ccv3";
import { exportActorLorebook, } from "../../characters/exporters/lorebook";
import { exportLorebook, } from "../../characters/exporters/shared";
import { exportToToml, } from "../../characters/exporters/toml";
import { exportToYaml, } from "../../characters/exporters/yaml";
import {
  getActorLicensing,
  licenseExtension,
  licenseHeaders,
  withLicenseExtension,
} from "../../characters/license-enforcement";
import type { CanonicalCharacter, } from "../../characters/parser";
import { getMinimalPng, insertCharacterDataIntoPng, } from "../../characters/steganography";
import type { TranslatorFn, } from "../../i18n/types";
import { can, } from "../../users/permissions";
import { jsonParseOr, } from "../../utils";
import {
  ActorIdParams,
  ErrorResponse,
} from "../../validation/schemas";
import { HttpStatus, jsonError, } from "../http-utils";
import type { AuthContext as CanonicalAuthContext, } from "../http-utils/handler-context";
import type { HandlerOpts, } from "./types";

/** Auth fields injected by the global derive; kept out of Elysia's inferred ctx. */
interface AuthContext extends CanonicalAuthContext {
  t?: TranslatorFn;
}
type Ctx = Context & AuthContext;

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { actors: { ":actorId": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function exportRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "characters-export", },)
    .get(`${prefix}/actors/:actorId/export`, async (ctx,) => {
      const c = ctx as unknown as Ctx;
      const { userId, userRole, } = c;
      const format = ctx.query.format ?? "json";

      const actor = await database
        .selectFrom("actors",)
        .selectAll()
        .where("id", "=", ctx.params.actorId,)
        .executeTakeFirst();

      if (!actor) {
        return jsonError({
          message: c.t?.("characters.actorNotFound",) ?? "Actor not found",
          status: HttpStatus.NotFound,
        },);
      }

      // Own vs cross-user distinction: the own branch requires `export.own`;
      // the cross-user branch requires `export.any` (tranche 2 makes the old
      // broad `admin.character` bypass expressible per role). Cross-user
      // denials keep the 404 shape so outsiders cannot probe for existence.
      const isCrossUser = actor.user_id !== userId;
      if (isCrossUser) {
        if (actor.visibility !== "public" && !can(userRole, "export.any",)) {
          return jsonError({
            message: c.t?.("characters.actorNotFound",) ?? "Actor not found",
            status: HttpStatus.NotFound,
          },);
        }
      } else if (!can(userRole, "export.own",)) {
        return jsonError({
          message: c.t?.("errors.forbidden",) ?? "Forbidden",
          status: HttpStatus.Forbidden,
        },);
      }

      // Rebuild the lorebook from `actor_lore_entries`: the import epilogue
      // writes `character_book` into those rows, and nothing read them back, so
      // a shared character lost its whole lorebook on export
      // (BUG-community-share-missing-lorebook-export).
      const lorebook = await exportActorLorebook(database, ctx.params.actorId,);

      // Convert to canonical format
      const canonical: CanonicalCharacter = {
        name: actor.display_name,
        description: actor.description ?? "",
        personality: actor.personality ?? "",
        appearance: actor.appearance ?? "",
        default_outfit: actor.default_outfit ?? "",
        outfits: actor.outfits ? jsonParseOr(actor.outfits, [],) : [],
        scenario: actor.scenario ?? undefined,
        welcome_message: actor.welcome_message ?? undefined,
        mes_example: actor.mes_example ?? undefined,
        system_prompt: actor.system_prompt ?? undefined,
        post_history_instructions: actor.post_history_instructions ?? undefined,
        creator: actor.creator ?? undefined,
        creator_notes: actor.creator_notes ?? undefined,
        character_version: actor.character_version ?? undefined,
        alternate_greetings: actor.alternate_greetings
          ? jsonParseOr(actor.alternate_greetings, [],)
          : undefined,
        tags: cardTags(actor.settings,),
        extensions: cardExtensions(actor.settings,),
        lorebook,
      };

      const safeName = actor.display_name.replaceAll(/[^a-z0-9]/gi, "_",).toLowerCase();

      // License enforcement: declare the license and reuse warnings on every
      // exported card, and embed the license in structured payloads (TASK-030).
      const licensing = await getActorLicensing(database, ctx.params.actorId,);
      const licensingHeaders = licenseHeaders(licensing,);
      const licenseData = licensing ? { extensions: { license: licenseExtension(licensing,), }, } : {};

      // If stored as YAML/TOML with raw source, return the raw source for fidelity
      const sourceFormat = (actor as Record<string, unknown>).data_source_format as string | undefined;
      const rawSource = (actor as Record<string, unknown>).data_raw as string | undefined;

      if (
        sourceFormat &&
        rawSource &&
        sourceFormat === format &&
        (format === "yaml" || format === "toml")
      ) {
        const contentType = format === "yaml" ? "text/yaml" : "text/plain";
        return new Response(rawSource, {
          headers: {
            "Content-Type": `${contentType}; charset=utf-8`,
            "Content-Disposition": `attachment; filename="${safeName}.${format}"`,
            ...licensingHeaders,
          },
        },);
      }

      switch (format) {
        case "yaml": {
          return new Response(exportToYaml(canonical,), {
            headers: {
              "Content-Type": "text/yaml; charset=utf-8",
              "Content-Disposition": `attachment; filename="${safeName}.yaml"`,
              ...licensingHeaders,
            },
          },);
        }

        case "toml": {
          return new Response(exportToToml(canonical,), {
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Content-Disposition": `attachment; filename="${safeName}.toml"`,
              ...licensingHeaders,
            },
          },);
        }

        case "png": {
          const dataObj: Record<string, unknown> = {
            name: canonical.name,
            description: canonical.description,
            personality: canonical.personality,
            appearance: canonical.appearance,
            default_outfit: canonical.default_outfit,
            outfits: canonical.outfits,
            scenario: canonical.scenario,
            first_mes: canonical.welcome_message,
            mes_example: canonical.mes_example,
            system_prompt: canonical.system_prompt,
            post_history_instructions: canonical.post_history_instructions,
            creator_notes: canonical.creator_notes,
            creator: canonical.creator,
            character_version: canonical.character_version,
            alternate_greetings: canonical.alternate_greetings,
            tags: canonical.tags,
            // Same lorebook epilogue as the JSON formats: the embedded PNG card
            // silently dropped `character_book`.
            character_book: canonical.lorebook
              ? exportLorebook(canonical.lorebook,)
              : undefined,
            ...licenseData,
          };

          const pngBuf = insertCharacterDataIntoPng(getMinimalPng(), dataObj,);
          return new Response(new Uint8Array(pngBuf,), {
            headers: {
              "Content-Type": "image/png",
              "Content-Disposition": `attachment; filename="${safeName}.png"`,
              ...licensingHeaders,
            },
          },);
        }

        case "charx": {
          // Derive the payload from the canonical CCv3 exporter instead of
          // hand-copying fields: the copy had already drifted and never emitted
          // `character_book` (nor the card timestamps), so a charx round trip
          // silently lost the whole lorebook
          // (BUG-community-share-missing-lorebook-export).
          const v3Data = exportToCcV3(canonical,);
          const v3Payload = v3Data.data as Record<string, unknown>;
          if (licensing) {
            const extensions = typeof v3Payload["extensions"] === "object" && v3Payload["extensions"] !== null
              ? v3Payload["extensions"] as Record<string, unknown>
              : {};

            extensions["license"] = licenseExtension(licensing,);
            v3Payload["extensions"] = extensions;
          }

          // Fetch linked assets for the character
          const assetRows = await database
            .selectFrom("asset_links",)
            .innerJoin("assets", "assets.id", "asset_links.asset_id",)
            .select(["assets.storage_path", "assets.filename",],)
            .where("asset_links.entity_type", "=", "actor",)
            .where("asset_links.entity_id", "=", ctx.params.actorId,)
            .execute();

          const assets: { path: string; data: Buffer }[] = [];
          for (const a of assetRows) {
            const data = readFileSync(a.storage_path,);
            if (data.length > 0) {
              assets.push({ path: a.filename, data, },);
            }
          }

          const charxBuf = await createCharx(v3Data, assets,);
          return new Response(new Uint8Array(charxBuf,), {
            headers: {
              "Content-Type": "application/zip",
              "Content-Disposition": `attachment; filename="${safeName}.charx"`,
              ...licensingHeaders,
            },
          },);
        }

        case "ccv2": {
          return new Response(withLicenseExtension(exportToCcV2Json(canonical,), licensing,), {
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition": `attachment; filename="${safeName}.json"`,
              ...licensingHeaders,
            },
          },);
        }

        case "ccv3":
        case "json":
        default: {
          return new Response(withLicenseExtension(exportToCcV3Json(canonical,), licensing,), {
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition": `attachment; filename="${safeName}.json"`,
              ...licensingHeaders,
            },
          },);
        }
      }
    }, {
      params: ActorIdParams,
      response: {
        200: t.Any(),
        403: ErrorResponse,
        404: ErrorResponse,
      },
    },);
}
