// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { RepoAccessPrincipal, } from "../../integrations/harness/repo-access/principal-scope";
import { ChatIdParams, ErrorResponse, MessageCreateBody, } from "../../validation/schemas";
import { requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { createEntityConfirmRoutes, } from "./create-entity-confirm";
import { sendUserMessage, } from "./send-message";
import type { HandlerOpts, } from "./types";

/**
 * POST /chats/:id/messages — thin route over {@link sendUserMessage}.
 *
 * The handler body was extracted into `send-message.ts` (+ `send-intake.ts`
 * for the pre-insert gates) so the loop-lore-facade `chat.send` op shares the
 * same pipeline. Pure refactor: Elysia still validates `body`/`params`/
 * `response` here, and the pipeline behavior is byte-for-byte the old one.
 * @param opts
 * @param prefix
 */
export function createRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, asyncStore, } = opts;

  return new Elysia({ name: "messages-create", },)
    .post(
      `${prefix}/chats/:id/messages`,
      async (ctx,) => {
        const auth = requestAuth(ctx,);
        const actorId = requireUserId(ctx,);
        if (typeof actorId !== "string") { return actorId; }
        const { id: chatId, } = ctx.params as { id: string };
        const body = ctx.body as typeof MessageCreateBody.static;
        // credentialId/requestId are attached by derives but not modeled in AuthFields.
        const credentialId = "credentialId" in ctx && typeof ctx.credentialId === "string"
          ? ctx.credentialId
          : null;

        const requestId = "requestId" in ctx && typeof ctx.requestId === "string"
          ? ctx.requestId
          : undefined;

        // ponytail: no server-side JWT-user → worktree assignment exists here,
        // so `user` principals stay fail-closed; only the server-minted
        // `internal-service` kind takes the resolver's trusted branch. Upgrade
        // by reading a server-side assignment in the auth derive, never a body.
        const principal: RepoAccessPrincipal | undefined = auth.principalKind
          ? {
            kind: auth.principalKind,
            userId: auth.userId,
            credentialId,
          }
          : undefined;

        return sendUserMessage({
          database,
          config,
          asyncStore,
          userId: actorId,
          userRole: auth.userRole,
          chatId,
          body,
          principal,
          t: auth.t,
          request: ctx.request as Request,
          requestId,
        },);
      },
      {
        params: ChatIdParams,
        body: MessageCreateBody,
        response: {
          // Slash-command / GM-tool handled outcomes answer 200 (commandResponse), not 201.
          200: t.Any(),
          201: t.Object({ id: t.String(), context: t.Any(), },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          // Pending VN choice / question — a state conflict, not a permission one.
          409: ErrorResponse,
          429: ErrorResponse,
          500: ErrorResponse,
          503: ErrorResponse,
        },
      },
    )
    .use(createEntityConfirmRoutes(opts, prefix,),);
}
