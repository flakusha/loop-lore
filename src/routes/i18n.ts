// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * i18n Routes
 *
 * API endpoints for locale information and message translations.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { getLocaleInfo, getSupportedLocales, isUiLocaleSelection, } from "../i18n/locale-registry";
import { jsonParseOr, jsonStringifyOr, } from "../utils";
import { ErrorResponse, } from "../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "./http-utils";
import { requestAuth, } from "./http-utils/handler-context";

/** */
export interface I18nRoutesOpts {
  database: Kysely<DB>;
}

/**
 * i18n API routes.
 *
 * GET /api/i18n/locales — List supported locales with metadata
 * PATCH /api/i18n/locale — Set user's preferred locale
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { i18n: { locales: { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function i18nRoutes({ database, }: I18nRoutesOpts, prefix = "/api",) {
  return new Elysia({ name: "i18n", },)
    .get(`${prefix}/i18n/locales`, () => {
      const supported = getSupportedLocales();
      const locales = [];
      for (const id of supported) {
        const info = getLocaleInfo(id,);
        locales.push({
          id: info?.id ?? id,
          name: info?.name ?? id,
          nativeName: info?.nativeName ?? id,
          direction: info?.direction ?? "ltr",
        },);
      }

      return jsonResponse({
        locales,
        default: "en",
        supportsAuto: true,
      },);
    }, {
      response: {
        200: t.Object({
          locales: t.Array(t.Object({
            id: t.String(),
            name: t.String(),
            nativeName: t.String(),
            direction: t.String(),
          },),),
          default: t.String(),
          supportsAuto: t.Boolean(),
        },),
      },
      detail: {
        summary: "List supported locales",
        description: "Retrieve all supported locales with metadata including native name and text direction.",
        tags: ["i18n",],
      },
    },)
    .patch(
      `${prefix}/i18n/locale`,
      async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }

        const body = ctx.body;
        const newLocale = body.locale;

        if (!newLocale) {
          return jsonError({
            message: requestAuth(ctx,).t?.("i18n.localeRequired",) ?? "Locale is required",
            status: HttpStatus.BadRequest,
          },);
        }

        if (!isUiLocaleSelection(newLocale,)) {
          return jsonError({
            message: requestAuth(ctx,).t?.("i18n.invalidLocale",) ?? "Invalid locale",
            status: HttpStatus.BadRequest,
          },);
        }

        // Update user settings with locale preference
        const user = await database
          .selectFrom("users",)
          .select("settings",)
          .where("id", "=", userId,)
          .executeTakeFirst();

        const currentSettings = user?.settings ? jsonParseOr(user.settings, {},) : {};
        const updatedSettings = { ...currentSettings, locale: newLocale, };

        await database
          .updateTable("users",)
          .set({ settings: jsonStringifyOr(updatedSettings,), },)
          .where("id", "=", userId,)
          .execute();

        return jsonResponse({ locale: newLocale, },);
      },
      {
        body: t.Object({ locale: t.String(), },),
        response: {
          200: t.Object({ locale: t.String(), },),
          401: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Set user locale",
          description: "Update the authenticated user's preferred locale setting.",
          tags: ["i18n",],
        },
      },
    );
}
