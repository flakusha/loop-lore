// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { requestAuth, } from "../http-utils/handler-context";
import { applyI18n, htmlResponse, } from "./layout";
import { redirectUnlessFragment, } from "./negotiate";
import { serveStaticPartial, } from "./static-partials";

/**
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { partials: { ":page": { ":section": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function staticRoutes() {
  return new Elysia({ name: "views-static", },)
    .get("/partials/:page/:section", (ctx,) => {
      const fragmentRedirect = redirectUnlessFragment(ctx, false,);
      if (fragmentRedirect) { return fragmentRedirect; }

      const name = `${ctx.params.page}/${ctx.params.section}`;
      const url = new URL(ctx.request.url,);
      const content = serveStaticPartial(name, url.searchParams,);
      if (!content) { return new Response("Not found", { status: 404, },); }
      return htmlResponse(applyI18n(content, requestAuth(ctx,).t,),);
    }, {
      response: { 200: t.Any(), 302: t.Any(), 404: t.String(), },
    },);
}
